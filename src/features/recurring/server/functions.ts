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
import { requireCardEntryEnabled } from '../../payment-cards/server/write-gate'
import { createServerFn } from '@tanstack/react-start'

import { todayIn } from '../../../lib/dates'
import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  calendarDayFilters,
  calendarMonthFilters,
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
  listRuleRevisions as listRuleRevisionsService,
  listRuleTrash as listRuleTrashService,
  listRules as listRulesService,
  pauseRule as pauseRuleService,
  purgeRule as purgeRuleService,
  restoreRule as restoreRuleService,
  resumeRule as resumeRuleService,
  updateRule as updateRuleService,
} from './service'
import {
  calendarDay as calendarDayModel,
  calendarMonth as calendarMonthModel,
} from './queries'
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

/**
 * Calendar read models (owner-directed redesign): the month's per-day
 * totals and one day's entries. Reads, so GET; the browser sends only the
 * month/date — "today" is injected here in the user's zone (ADR-0006) and
 * month defaults to it, exactly like the upcoming projection.
 */
export const calendarMonth = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(calendarMonthFilters))
  .handler(({ data, context }) => {
    const today = appToday(context.timeZone)
    return runProtected(context.requestId, () =>
      calendarMonthModel(context.scope, {
        month: data.month ?? today.slice(0, 7),
        today,
      }),
    )
  })

export const calendarDay = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(calendarDayFilters))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      calendarDayModel(context.scope, {
        date: data.date,
        today: appToday(context.timeZone),
      }),
    ),
  )

/** Mutations are always POST (Architecture §7); `now` stays server-side. */
export const createRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(createRuleInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => {
      if (data.cardId !== undefined) requireCardEntryEnabled()
      return createRuleService(context.scope, data, new Date())
    }),
  )

export const updateRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(updateRuleInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => {
      if (data.cardId !== undefined) requireCardEntryEnabled()
      return updateRuleService(context.scope, data, new Date())
    }),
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

/** AC14.2: one rule's edit history, newest first (capped). */
export const listRuleRevisions = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listRuleRevisionsService(context.scope, data),
    ),
  )

/** AC14.1: restore a soft-deleted rule (never backfills; AC14.3 via the run
 * stamp reset). */
export const restoreRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      restoreRuleService(context.scope, data, new Date()),
    ),
  )

/** AC14.1: permanently delete a trashed rule (AC5.10 guard re-asserted). */
export const purgeRule = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(recurringValidator(ruleIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      purgeRuleService(context.scope, data),
    ),
  )

/** AC14.1: the rules' Trash entries (capped, newest deletion first). */
export const listRuleTrash = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () => listRuleTrashService(context.scope)),
  )
