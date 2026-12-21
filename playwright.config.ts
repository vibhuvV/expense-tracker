import { defineConfig, devices } from '@playwright/test'

/**
 * End-to-end tests (tests/e2e) against a production build served by
 * `vite preview` on port 3100 (docs/AGENTS.md: e2e gets its own port so it
 * never collides with a dev server on 3000). Component tests are Vitest
 * browser mode (tests/client) — they intentionally do NOT run here.
 *
 * DATABASE_URL points at expense_tracker_test: E2E owns its database and may
 * write data. Node's `.env` loader does not override already-set variables,
 * so this value wins over the developer's .env inside the web server.
 *
 * MAIL_OUTBOX_FILE lives inside the already-gitignored test-results/ dir:
 * the `file` mail provider (src/server/mailer.ts) appends every verification
 * mail there and the e2e verification-email flow asserts on its contents.
 */
const TEST_DB_URL = (() => {
  const raw =
    process.env.DATABASE_URL ??
    'postgres://postgres:postgres@localhost:5432/expense_tracker'
  const url = new URL(raw)
  url.pathname = '/expense_tracker_test'
  return url.toString()
})()

// Same loading rule as src/lib/env.ts: a missing .env is fine (values then
// come from the real environment), and already-set variables are not
// overridden. Needed here because this config process is the one that
// exports BETTER_AUTH_SECRET into the web server below.
try {
  process.loadEnvFile()
} catch {
  // No .env in this environment — real environment variables are the source.
}

const BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET

if (!BETTER_AUTH_SECRET) {
  // Fail at config load, before the web server boots into the real
  // validator's less obvious refusal (src/lib/env.ts).
  throw new Error(
    'BETTER_AUTH_SECRET is not set. The e2e web server refuses to boot without it: export it locally (it may live in .env, generate with `openssl rand -base64 32`).',
  )
}

export default defineConfig({
  expect: { timeout: process.env.SLOW_TEST_HOST === '1' ? 30_000 : 5_000 },
  testDir: 'tests/e2e',
  fullyParallel: true,
  // Journey default: 30s is enough per step on a warm server, but the
  // first navigation of a cold worker pays route compilation — 60s keeps
  // that off the critical path without masking real slowness.
  timeout: 60_000,
  globalSetup: 'tests/e2e/global-setup.ts',
  retries: process.env.CI ? 2 : 1,
  reporter: process.env.CI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list']],
  use: {
    baseURL: 'http://localhost:3100',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'pnpm build && pnpm exec vite preview --port 3100 --strictPort',
    url: 'http://localhost:3100/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      DATABASE_URL: TEST_DB_URL,
      APP_ORIGIN: 'http://localhost:3100',
      CARD_ENTRY_ENABLED: 'true',
      // Pin the auth URL so a developer's .env BETTER_AUTH_URL cannot leak
      // into the reset email's redirect target during E2E runs.
      BETTER_AUTH_URL: 'http://localhost:3100',
      // The `file` mail provider (src/server/mailer.ts) so the
      // verification-email test can assert on the outbox below; path is
      // inside the gitignored test-results/ dir.
      EMAIL_PROVIDER: 'file',
      MAIL_OUTBOX_FILE: 'test-results/e2e-mail-outbox.jsonl',
      // src/lib/env.ts requires this since task 1.2 — without it the
      // preview fails its own boot validation. Never a real secret in this
      // file: read from the environment (CI supplies it via the repository
      // secret in .github/workflows/ci.yml).
      BETTER_AUTH_SECRET,
    },
  },
})
