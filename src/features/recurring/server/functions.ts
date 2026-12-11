/**
 * Recurring server functions — the client-facing boundary of this feature
 * (Architecture §7). Literal `createServerFn` chains only: the Start
 * compiler transforms a chain when — and only when — `createServerFn(...)`
 * starts it and a simple identifier receives it.
 *
 * Every protected chain attaches the shared `sessionMiddleware` (the real
 * security boundary; a route guard is UX only) and funnels errors through
 * `runProtected`. Business logic lives in service.ts and upcoming.ts; this
 * file holds none. "Today" is computed HERE, server-side, in the signed-in
 * user's time zone (ADR-0006) — the browser never derives a calendar day.
 */
import { createServerFn } from '@tanstack/react-start'

import { todayIn } from '../../../lib/dates'
import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  draftFromTransactionInput,
  ruleFilters,
  ruleIdInput,
  upcomingFilters,
  updateRuleInput,
  createRuleInput,
} from '../schema'
import {
  cancelRule as cancelRuleService,
  createRule as createRuleService,
  deleteRule as deleteRuleService,
  getRule as getRuleService,
  getRuleDraftFromTransaction as getRuleDraftFromTransactionService,
  listRules as listRulesService,
  pauseRule as pauseRuleService,
  resumeRule as resumeRuleService,
  updateRule as updateRuleService,
} from './service'
import { upcomingBills } from './upcoming'
import { recurringValidator } from './validation'

/** The server-side "today" in the signed-in user's zone (ADR-0006). */
function appToday(timeZone: string): string {
  return todayIn(timeZone, new Date())
}

/** Reads are safe to cache-bust per request; the middleware sends no-store. */
export const listRules = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleFilters))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listRulesService(context.scope, data, appToday(context.timeZone)),
    ),
  )

export const getRule = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      getRuleService(context.scope, data, appToday(context.timeZone)),
    ),
  )

/** AC5.9: "Make recurring" prefill from an existing transaction. */
export const getRuleDraftFromTransaction = createServerFn({
  method: 'GET',
})
  .middleware([sessionMiddleware])
  .validator(recurringValidator(draftFromTransactionInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      getRuleDraftFromTransactionService(context.scope, data),
    ),
  )

/** AC6.1–AC6.5: the next-30-days list plus the month grid. */
export const getUpcomingBills = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(upcomingFilters))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      upcomingBills(context.scope, {
        ...data,
        today: appToday(context.timeZone),
      }),
    ),
  )

/** Mutations are always POST (Architecture §7); `now` stays server-side. */
export const createRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(createRuleInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      createRuleService(context.scope, data, new Date()),
    ),
  )

export const updateRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(updateRuleInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      updateRuleService(context.scope, data, new Date()),
    ),
  )

export const pauseRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      pauseRuleService(context.scope, data, new Date()),
    ),
  )

export const resumeRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      resumeRuleService(context.scope, data, new Date()),
    ),
  )

export const cancelRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      cancelRuleService(context.scope, data, new Date()),
    ),
  )

/** AC5.10: refused with counts when the rule has generated transactions. */
export const deleteRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      deleteRuleService(context.scope, data, new Date()),
    ),
  )
