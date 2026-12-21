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

// Under CPU contention a timed-out fixture can still hold locks when the
// next suite truncates its tables. Allow more headroom on small Cloud hosts.
const slowHost = process.env.SLOW_TEST_HOST === '1'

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
          testTimeout: slowHost ? 180_000 : 30_000,
          hookTimeout: slowHost ? 300_000 : 60_000,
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
          ...(slowHost ? { testTimeout: 60_000 } : {}),
          include: ['tests/client/**/*.test.{ts,tsx}'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
        // Beta-channel skew (upstream): @tanstack/react-start@1.170.1 pins
        // @tanstack/start-server-core@1.169.46 EXACTLY, and no 1.170.x of
        // server-core exists (npm latest = 1.169.46) — so the pin cannot be
        // aligned away. 1.169.46's createStartHandler.js does a lazy
        // import('#tanstack-start-entry') that its own package.json imports
        // map does not declare (the specifier only exists in the newer
        // channel), and the Vite dep optimizer's full-graph scan of
        // react-start (pulled in by the feature functions.ts createServerFn
        // imports) dies on it. Excluded, the browser loads react-start's
        // real ESM and the client tests exercise only its client core, so
        // the server handler is never requested.
        // DELETE THIS when react-start ships with a start-server-core whose
        // imports map declares #tanstack-start-entry (verify with
        // `node -e "console.log(require('@tanstack/start-server-core/package.json').imports)"`).
        optimizeDeps: {
          include: [
            'react',
            'react/jsx-runtime',
            'react/jsx-dev-runtime',
            'react-dom/client',
          ],
          exclude: ['@tanstack/react-start', '@tanstack/start-server-core'],
        },
      }),
    ],
  },
})
