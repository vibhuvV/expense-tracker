import { investmentReviewKey } from '../../investments/client/keys'
import { queryOptions, type QueryClient } from '@tanstack/react-query'

import { invalidateHealthScore } from '../../health-score/client/keys'
import {
  listBudgetRevisions,
  listBudgetsForMonth,
  listBudgetTrash,
} from '../server/functions'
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
          (await readBudgetError(error, 'Could not load the budgets.')).message,
        )
      }
    },
  })
}

/** AC14.2: one budget row's edit history, newest first (capped). */
export function budgetRevisionsQuery(userId: string, budgetRowId: string) {
  return queryOptions({
    queryKey: budgetsKeys.revisions(userId, budgetRowId),
    queryFn: async ({ signal }) => {
      try {
        return await listBudgetRevisions({
          data: { id: budgetRowId },
          signal,
        })
      } catch (error) {
        throw new Error(
          (await readBudgetError(error, 'Could not load the history.')).message,
        )
      }
    },
  })
}

/** AC14.1: the budgets' Trash entries (capped, newest removal first). */
export function budgetTrashQuery(userId: string) {
  return queryOptions({
    queryKey: budgetsKeys.trash(userId),
    queryFn: async ({ signal }) => {
      try {
        return await listBudgetTrash({ signal })
      } catch (error) {
        throw new Error(
          (await readBudgetError(error, 'Could not load the deleted budgets.'))
            .message,
        )
      }
    },
  })
}

/**
 * One helper for the aggregate: every month's view at once (including the
 * Trash, nested under the root), plus the health score (8.4 handoff — a
 * budget change moves the current-month budget adherence).
 */
export function invalidateBudgets(client: QueryClient, userId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: investmentReviewKey(userId) }),
    client.invalidateQueries({ queryKey: budgetsKeys.root(userId) }),
    invalidateHealthScore(client, userId),
  ])
}
