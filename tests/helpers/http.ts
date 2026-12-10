/**
 * Boots the real application over HTTP for server tests (plan risk #8:
 * Start's test-runner support is experimental, so HTTP behaviour — health
 * route, security headers, CSRF — is proven against a production build
 * served by `vite preview`, the same mechanism the E2E suite uses).
 *
 * Once per run: `vite build`, then `vite preview` on a scratch port picked by
 * the OS. The child runs in its own process group so `close()` can take the
 * whole tree down — no dev servers may survive a test run.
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

function run(args: string[]): ChildProcess {
  return spawn(process.execPath, [VITE_BIN, ...args], {
    cwd: ROOT,
    stdio: 'ignore',
    detached: true, // own process group, so the preview tree dies with close()
    // Vitest runs this under NODE_ENV=test; a build in test mode emits the
    // dev JSX runtime into the server bundle, which then 500s on every page.
    env: { ...process.env, NODE_ENV: 'production' },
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

/**
 * Builds the app (unless one was built for this process already) and serves
 * it. The environment comes from the parent process plus .env, exactly like a
 * normal `pnpm preview`.
 */
export async function startTestServer(): Promise<TestServer> {
  const build = run(['build'])
  const buildExit = await new Promise<number | null>((resolve, reject) => {
    build.once('exit', resolve)
    build.once('error', reject)
  })
  if (buildExit !== 0) {
    throw new Error(`vite build failed with exit code ${buildExit}`)
  }

  const port = await pickFreePort()
  // --bypass-lock: Vite 8 refuses a second `vite preview` for the same
  // project (a per-project lock file). Our preview is isolated — its own
  // freshly picked port, killed with its process group in close() — so it
  // must not fight a preview another agent/test run left running.
  // --host pins the bind address: a bare `localhost` can resolve to ::1 only.
  const server = run([
    'preview',
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--strictPort',
    '--bypass-lock',
  ])
  const baseUrl = `http://127.0.0.1:${port}`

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
