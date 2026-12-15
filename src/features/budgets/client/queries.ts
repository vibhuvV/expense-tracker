import { queryOptions, type QueryClient } from '@tanstack/react-query'

import { listBudgetsForMonth } from '../server/functions'
import { budgetsKeys } from './keys'
import { readBudgetError } from './request-error'

export { budgetsKeys } from './keys'

/**
 * The month page read model (AC8.2/AC8.5/AC8.6): budgeted categories with
 * spent + status, plus the unbudgeted list. An omitted month defaults to
 * the current month server-side in the user's zone (ADR-0006) — the same
 * contract as the insights queries.
 */
export function budgetMonthQuery(userId: string, month?: string) {
  return queryOptions({
    queryKey: budgetsKeys.month(userId, month),
    queryFn: async ({ signal }) => {
      try {
        return await listBudgetsForMonth({
          data: month ? { month } : {},
          signal,
        })
      } catch (error) {
        throw new Error(
          (await readBudgetError(error, 'Could not load the budgets.'))
            .message,
        )
      }
    },
  })
}

/** One helper for the aggregate: every month's view at once. */
export function invalidateBudgets(client: QueryClient, userId: string) {
  return client.invalidateQueries({ queryKey: budgetsKeys.root(userId) })
}
