/**
 * TEST FIXTURE — POST /_serverFn/selftest
 *
 * A Phase 0 smoke target that exists only so the server test suite can prove,
 * over a real server, that a server function is reachable over HTTP:
 *   - same-origin POST → 200 `{ pong: <message> }` (CSRF allows it),
 *   - cross-site POST (spoofed Origin) → 403 (CSRF rejects it).
 * See tests/server/http.test.ts.
 *
 * Two non-obvious things about this file:
 * 1. It lives in src/routes/api/ (not src/server/) because the Start compiler
 *    only registers server functions from modules in the route/build graph —
 *    a file under src/server/ that nothing imports is never compiled.
 * 2. It calls `createServerFn` directly (bypassing `publicFn()`) because the
 *    compiler transforms only literal `createServerFn(...)` chains; a chain
 *    wrapped in a factory is never split into client/server halves and gets
 *    no endpoint. This is the ONE allowed exception to the lint ban — it is
 *    also documented in eslint.config.js.
 *
 * The stable endpoint id comes from `serverFns.generateFunctionId` in
 * vite.config.ts, so tests do not depend on the compiler's hash scheme.
 * Remove this file (and the vite.config.ts + lint exceptions) in Phase 1,
 * when real session-protected server functions exist to test against.
 */
import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

export const ping = createServerFn({ method: 'POST' })
  .validator(zodValidator(z.object({ message: z.string() })))
  .handler(({ data }) => ({ pong: data.message }))

// Route anchor: registers this module in the build graph so the compiler
// processes the server function above. No page, no UI.
export const Route = createFileRoute('/api/selftest')({
  server: {
    handlers: {
      GET: () => new Response(null, { status: 204 }),
    },
  },
})
