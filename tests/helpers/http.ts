/**
 * Boots the real application over HTTP for server tests (plan risk #8:
 * Start's test-runner support is experimental, so HTTP behaviour — health
 * route, security headers, CSRF, and the Phase 1 auth flows — is proven
 * against a production build served by `vite preview`, the same mechanism
 * the E2E suite uses).
 *
 * Once per process: `vite build` (cached — several suites in one fork reuse
 * it), then `vite preview` on a scratch port picked by the OS per instance.
 * The child runs in its own process group so `close()` can take the whole
 * tree down — no dev servers may survive a test run.
 *
 * Environment: the parent process env (which includes the developer's .env,
 * loaded by src/lib/env.ts) overridden by the caller's `env` map, plus the
 * auth stack pinned to the SERVED origin (APP_ORIGIN / BETTER_AUTH_URL)
 * unless the caller pinned them explicitly — Better Auth builds the
 * verification and reset links from that origin and keeps `trustedOrigins`
 * in sync with it. Pass EMAIL_PROVIDER=file + MAIL_OUTBOX_FILE to read the
 * verification and reset mails out of the outbox (ADR-0014).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

export interface TestServer {
  /** Root URL, e.g. http://localhost:43210 — reachable until close(). */
  baseUrl: string
  close: () => Promise<void>
}

const ROOT = process.cwd()
const VITE_BIN = 'node_modules/vite/bin/vite.js'

function run(args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, [VITE_BIN, ...args], {
    cwd: ROOT,
    stdio: 'ignore',
    detached: true, // own process group, so the preview tree dies with close()
    // Vitest runs this under NODE_ENV=test; a build in test mode emits the
    // dev JSX runtime into the server bundle, which then 500s on every page.
    env,
  })
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError = 'never tried'
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
      lastError = `status ${response.status}`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await sleep(300)
  }
  throw new Error(`Test server did not become ready at ${url}: ${lastError}`)
}

/** Build promise cached across startTestServer calls in this process. */
let buildPromise: Promise<void> | undefined

function buildOnce(): Promise<void> {
  buildPromise ??= (async () => {
    // NODE_ENV=production for the build (see run()) — the same env the preview
    // child gets, so the emitted bundle matches the served one.
    const build = run(['build'], {
      ...process.env,
      NODE_ENV: 'production',
      TEST_SERVER_FN_IDS: 'true',
    })
    const buildExit = await new Promise<number | null>((resolve, reject) => {
      build.once('exit', resolve)
      build.once('error', reject)
    })
    if (buildExit !== 0) {
      buildPromise = undefined
      throw new Error(`vite build failed with exit code ${buildExit}`)
    }
  })()
  return buildPromise
}

/**
 * Builds the app (once per process, however many servers a suite needs) and
 * serves it with the caller's `env` overrides applied over the inherited
 * environment.
 */
export async function startTestServer(
  env: Record<string, string> = {},
): Promise<TestServer> {
  // Fail before spending a build: src/lib/env.ts (loaded inside the child)
  // refuses to start without a signing secret, so auth routes would 500.
  const secret = env.BETTER_AUTH_SECRET ?? process.env.BETTER_AUTH_SECRET
  if (!secret) {
    throw new Error(
      'BETTER_AUTH_SECRET is not set. The preview server refuses to boot without it: export it locally (it may live in .env, generate with `openssl rand -base64 32`).',
    )
  }
  await buildOnce()

  const port = await pickFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  // --bypass-lock: Vite 8 refuses a second `vite preview` for the same
  // project (a per-project lock file). Our preview is isolated — its own
  // freshly picked port, killed with its process group in close() — so it
  // must not fight a preview another agent/test run left running.
  // --host pins the bind address: a bare `localhost` can resolve to ::1 only.
  const server = run(
    [
      'preview',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort',
      '--bypass-lock',
    ],
    {
      ...process.env,
      NODE_ENV: 'production',
      ...env,
      // The served origin is only known here (scratch port): pin the auth
      // stack to it — verification/reset links are built from BETTER_AUTH_URL
      // and `trustedOrigins` must cover the origin browsers and tests send —
      // unless the caller pinned either value explicitly.
      APP_ORIGIN: env.APP_ORIGIN ?? baseUrl,
      BETTER_AUTH_URL: env.BETTER_AUTH_URL ?? env.APP_ORIGIN ?? baseUrl,
    },
  )

  try {
    await waitFor(`${baseUrl}/api/health`, 60_000)
  } catch (error) {
    server.kill('SIGTERM')
    throw error
  }

  return {
    baseUrl,
    async close() {
      if (server.pid === undefined) return
      // Negative pid kills the whole detached process group (vite + workers).
      try {
        process.kill(-server.pid, 'SIGTERM')
      } catch {
        /* already gone */
      }
      const exited = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 3_000)
        server.once('exit', () => {
          clearTimeout(timer)
          resolve(true)
        })
      })
      if (!exited) {
        try {
          process.kill(-server.pid, 'SIGKILL')
        } catch {
          /* already gone */
        }
      }
    },
  }
}
