/**
 * Better Auth's HTTP handler, mounted at /api/auth/* (ADR-0003, Architecture
 * §7). Server routes are the transport — all authentication logic lives in
 * the Better Auth instance (src/server/auth.ts).
 *
 * `ANY` is TanStack Start's catch-all method key: Better Auth's endpoints
 * answer on GET (e.g. OAuth callbacks, .well-known) and POST (sign-in,
 * sign-up, reset) alike, and each request's method is dispatched internally.
 * The handler receives the original Request and returns a Response.
 *
 * The request middleware from src/start.ts (security headers, request id,
 * logging) still wraps this handler; CSRF is deliberately scoped to
 * `serverFn` calls, because Better Auth enforces origin checks itself.
 */
import { createFileRoute } from '@tanstack/react-router'

import { auth } from '../../../server/auth'

export const Route = createFileRoute('/api/auth/$')({
  server: {
    handlers: {
      ANY: async ({ request }) => auth.handler(request),
    },
  },
})
