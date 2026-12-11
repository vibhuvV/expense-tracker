/**
 * TEST FIXTURE — POST /_serverFn/selftest
 *
 * Exists only so the server test suite can prove the REAL security boundary
 * over HTTP (task 1.5): a literal `createServerFn` chain that attaches the
 * shared `sessionMiddleware` from src/server/server-fn.ts. Wire-level status
 * today (BACKLOG #23): the registry is empty in production builds, so the
 * cookie-less call surfaces as 200 + `code: INTERNAL` instead of the 401
 * AppError shape. The schema guard checks middleware attachment, and the HTTP
 * test checks that the failure is not a CSRF rejection. Cross-site POST → 403 (CSRF
 * middleware, before the function runs) is fully observable today.
 * See tests/server/http.test.ts (the wire-level probes).
 *
 * It lives in src/routes/api/ because the Start compiler registers server
 * functions from modules in the route/build graph; a file under src/server/
 * that nothing imports is never compiled.
 *
 * The stable endpoint id comes from `serverFns.generateFunctionId` in
 * vite.config.ts, so tests do not depend on the compiler's hash scheme.
 */
import { createFileRoute } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { runProtected, sessionMiddleware } from '../../server/server-fn'

export const ping = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(zodValidator(z.object({ message: z.string() })))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => ({ pong: data.message })),
  )

// Route anchor: registers this module in the build graph so the compiler
// processes the server function above. No page, no UI.
export const Route = createFileRoute('/api/selftest')({
  server: {
    handlers: {
      GET: () => new Response(null, { status: 204 }),
    },
  },
})
