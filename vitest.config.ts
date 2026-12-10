/**
 * Vitest workspaces (ADR-0013): three projects, one runner.
 * - `unit`   — pure logic, node, no I/O.
 * - `server` — services against a real PostgreSQL; each process gets its own
 *              schema (tests/helpers/db.ts). One fork keeps DB setup orderly.
 * - `client` — components in a real browser through the Playwright provider.
 *
 * Framework code is never wired into these configs on purpose: TanStack
 * Start's test-runner support is experimental (plan risk #8), so services
 * stay framework-free and HTTP behaviour is proven over a real server
 * (tests/server/http.test.ts + tests/e2e).
 */
import { playwright } from '@vitest/browser-playwright'
import { defineConfig, defineProject } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      defineProject({
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/unit/**/*.test.{ts,tsx}'],
        },
      }),
      defineProject({
        test: {
          name: 'server',
          environment: 'node',
          include: ['tests/server/**/*.test.{ts,tsx}'],
          // DDL and real queries are slower than mocked unit work.
          testTimeout: 30_000,
          hookTimeout: 60_000,
          pool: 'forks',
          // One fork, sequentially reused across files: the whole project
          // shares a single process (and therefore a single test schema).
          // (vitest removed `poolOptions.forks.singleFork` in this line.)
          fileParallelism: false,
          isolate: false,
          // Distinct groupOrder is required when a project changes worker
          // limits (here: fileParallelism false → maxWorkers 1).
          sequence: { groupOrder: 1 },
        },
      }),
      defineProject({
        test: {
          name: 'client',
          include: ['tests/client/**/*.test.{ts,tsx}'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      }),
    ],
  },
})
