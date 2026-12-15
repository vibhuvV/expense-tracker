/**
 * Budgets server functions — the client-facing boundary of this feature
 * (Architecture §7). Literal `createServerFn` chains only: the Start
 * compiler transforms a chain when — and only when — `createServerFn(...)`
 * starts it and a simple identifier receives it.
 *
 * Every protected chain attaches the shared `sessionMiddleware` (the real
 * security boundary) and funnels errors through `runProtected`. Business
 * logic lives in service.ts; this file holds none. The list month defaults
 * to "today's month", computed HERE server-side in the signed-in user's
 * time zone (ADR-0006).
 */
import { createServerFn } from '@tanstack/react-start'

import { todayIn } from '../../../lib/dates'
import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  budgetMonthFilters,
  removeBudgetInput,
  setBudgetInput,
} from '../schema'
import {
  listForMonth as listForMonthService,
  removeBudget as removeBudgetService,
  setBudget as setBudgetService,
} from './service'
import { budgetValidator } from './validation'

/** AC8.2/AC8.5/AC8.6: budgets with spent + status, plus the unbudgeted list. */
export const listBudgetsForMonth = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(budgetValidator(budgetMonthFilters))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listForMonthService(context.scope, {
        month: data.month ?? todayIn(context.timeZone, new Date()).slice(0, 7),
      }),
    ),
  )

/** AC8.1: set or change a budget, effective from the (given or current) month. */
export const setBudget = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(budgetValidator(setBudgetInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      setBudgetService(context.scope, data, new Date()),
    ),
  )

/** AC8.1: remove (soft-archive) the whole budget of one category. */
export const removeBudget = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(budgetValidator(removeBudgetInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      removeBudgetService(context.scope, data, new Date()),
    ),
  )
