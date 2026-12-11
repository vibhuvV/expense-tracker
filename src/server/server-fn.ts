/**
 * The server-function security boundary (Architecture §7, ADR-0004).
 *
 * `features/<name>/server/functions.ts` write literal `createServerFn` chains that
 * attach `sessionMiddleware` and funnel handler errors through
 * `runProtected` — the compiler transforms only literal chains, so there is
 * deliberately no factory here any more (the Phase 0 publicFn/protectedFn
 * stubs are gone).
 *
 * CLIENT-BUNDLE NOTE: this module is imported by functions.ts, so it ships to
 * the browser with only its client-safe parts. `createMiddleware` and
 * `AppError` are safe; the Better Auth instance and the server utilities are
 * imported DYNAMICALLY inside the `.server()` callback, which the Start
 * compiler strips from the client bundle (verified in
 * handleCreateMiddleware.js) — a static top-level import would drag auth, pg
 * and process.env into the client graph.
 */
import { createMiddleware } from '@tanstack/react-start'

import { AppError, toClientError } from '../lib/errors'
// Client-safe (ADR-0006): dates.ts has no server-only imports and its
// Temporal use sits inside functions, so shipping it is fine.
import { DEFAULT_TIME_ZONE, todayIn } from '../lib/dates'
import { logger } from '../lib/logger'
import type { Scope } from '../db/owned'

const UNAUTHORIZED_MESSAGE = 'Please sign in to continue.'

/**
 * FRESHNESS GUARD (Phase 4, Architecture §6, ADR-0008): the first
 * authenticated request of a user's day materialises the user's due
 * recurring transactions. The stamp arrives with the session, so the
 * steady-state cost is a string compare; only a stale day does work.
 *
 * CLIENT-BUNDLE NOTE: the materialiser (and the pg/drizzle/env graph behind
 * it) is dynamically imported INSIDE this function, which is only reachable
 * from the middleware's `.server()` callback — a static import would ship
 * the whole database graph to the browser.
 *
 * Failure-tolerant BY CONTRACT (ADR-0008): a broken materialiser may never
 * lock a user out, so any error is logged (class only — never amounts,
 * emails or notes) and the request continues.
 */
async function runRecurringFreshness(
  scope: Scope,
  timeZone: string | null | undefined,
  lastRecurringRunOn: unknown,
  requestId: string,
): Promise<void> {
  try {
    const now = new Date()
    const today = todayIn(timeZone ?? DEFAULT_TIME_ZONE, now)
    // Better Auth types this additional field as a Date; the Drizzle adapter
    // returns the raw 'YYYY-MM-DD' column string — normalise both.
    const lastRun =
      typeof lastRecurringRunOn === 'string'
        ? lastRecurringRunOn.slice(0, 10)
        : lastRecurringRunOn instanceof Date
          ? lastRecurringRunOn.toISOString().slice(0, 10)
          : null
    if (lastRun === today) return
    const { materializeForUser } =
      await import('../features/recurring/server/materialize')
    await materializeForUser(scope, now)
  } catch (error) {
    logger.error('recurring freshness run failed; request continues', {
      requestId,
      errorClass: error instanceof Error ? error.name : 'Unknown',
    })
  }
}

/**
 * Function middleware attached by every protected server function. Loads the
 * session (httpOnly cookie → DB session), returns a 401 error without one,
 * then hands the handler a `Scope` via `context.scope` and marks the
 * authenticated response uncacheable.
 */
export const sessionMiddleware = createMiddleware({ type: 'function' }).server(
  async ({ context, next }) => {
    // Start types standalone middleware independently of the global request
    // middleware, although it passes the request context through at runtime.
    const requestContext = context as { requestId?: string } | undefined
    const requestId = requestContext?.requestId ?? crypto.randomUUID()
    return runProtected(requestId, async () => {
      const [{ auth }, { getRequest, setResponseHeader }] = await Promise.all([
        import('./auth'),
        import('@tanstack/react-start/server'),
      ])
      const session = await auth.api.getSession({
        headers: getRequest().headers,
      })
      if (!session?.user) {
        throw new AppError('UNAUTHORIZED', UNAUTHORIZED_MESSAGE)
      }

      // FRESHNESS HOOK (Phase 4, Architecture §6): run the materialiser
      // before the handler when the user's last run is older than today.
      const scope: Scope = { userId: session.user.id }
      await runRecurringFreshness(
        scope,
        session.user.timeZone,
        session.user.lastRecurringRunOn,
        requestId,
      )
      setResponseHeader('Cache-Control', 'no-store')
      return next({
        context: {
          scope,
          timeZone: session.user.timeZone ?? 'Asia/Kolkata',
        },
      })
    })
  },
)

/**
 * Server routes (`/api/export/*`, `/api/cron/*`, …) call this instead of the
 * middleware: returns the session user or throws the 401 AppError.
 */
export async function requireSession(headers: Headers): Promise<{
  id: string
  email: string
  name: string
}> {
  const { auth } = await import('./auth')
  const session = await auth.api.getSession({ headers })
  if (!session?.user) throw new AppError('UNAUTHORIZED', UNAUTHORIZED_MESSAGE)
  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  }
}

/**
 * Start catches handler errors before request middleware can see them. A
 * thrown Response preserves the status and the public error body on the wire.
 */
export async function runProtected<TResult>(
  requestId: string,
  fn: () => TResult | Promise<TResult>,
): Promise<TResult> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof Response) throw error
    throw serverFunctionError(error, requestId)
  }
}

function serverFunctionError(error: unknown, requestId: string): Response {
  const { body, status } = toClientError(error, requestId)
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}
