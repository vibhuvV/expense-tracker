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
 */
const TEST_DB_URL = (() => {
  const raw =
    process.env.DATABASE_URL ??
    'postgres://postgres:postgres@localhost:5432/expense_tracker'
  const url = new URL(raw)
  url.pathname = '/expense_tracker_test'
  return url.toString()
})()

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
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
    },
  },
})
