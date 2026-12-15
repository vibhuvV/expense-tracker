/**
 * Health-score server function — the client-facing boundary of this
 * feature (task 8.4, AC16.1–AC16.3, Architecture §7). One protected GET
 * with NO client input, as a literal `createServerFn` chain (the Start
 * compiler transforms literal chains only): "today" is computed HERE
 * server-side in the signed-in user's time zone (ADR-0006) and handed to
 * the assembler together with the request instant. The session middleware
 * is the security boundary; it also runs the recurring freshness guard.
 */
import { createServerFn } from '@tanstack/react-start'

import { todayIn } from '../../../lib/dates'
import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import { healthScore as healthScoreModel } from './queries'

export const getHealthScore = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) => {
    const now = new Date()
    const today = todayIn(context.timeZone, now)
    return runProtected(context.requestId, () =>
      healthScoreModel(context.scope, { today, now }),
    )
  })
