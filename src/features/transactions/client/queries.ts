import { investmentReviewKey } from '../../investments/client/keys'
import {
  infiniteQueryOptions,
  queryOptions,
  type QueryClient,
} from '@tanstack/react-query'

import { invalidatePaymentCards } from '../../payment-cards/client/queries'
import { budgetsKeys } from '../../budgets/client/keys'
import { goalsKeys } from '../../goals/client/keys'
import { invalidateHealthScore } from '../../health-score/client/keys'
import { insightsKeys } from '../../insights/client/keys'
import {
  calendarDayKeys,
  calendarKeys,
  upcomingKeys,
} from '../../recurring/client/keys'
import type { ListQuery, TrashQuery } from '../schema'
import {
  getRecentSpending,
  listRevisions,
  listTransactions,
  listTrash,
} from '../server/functions'
import { readTransactionError } from './request-error'

/**
 * Transactions query keys (one place, per Architecture §7): the list,
 * the single-transaction detail, the Trash and the revision history.
 * The insights, budgets and calendar key families join the invalidation
 * below when their phases (4, 6, …) introduce them.
 */
export const transactionKeys = {
  spending: (userId: string) => ['recent-spending', userId] as const,
  /** Root of every list query; prefix-matches every filter combination. */
  listRoot: (userId: string) => ['transactions', userId] as const,
  list: (userId: string, filters: ListQuery) =>
    [...transactionKeys.listRoot(userId), filters] as const,
  /** Root of ['transaction', userId, id] detail entries. */
  detailRoot: (userId: string) => ['transaction', userId] as const,
  detail: (userId: string, id: string) => ['transaction', userId, id] as const,
  /** Root of Trash pages. */
  trashRoot: (userId: string) => ['trash', userId] as const,
  trash: (userId: string, filters: TrashQuery) =>
    [...transactionKeys.trashRoot(userId), filters] as const,
  /** Root of revision histories for this user's entities. */
  revisionsRoot: (userId: string) => ['revisions', userId] as const,
  revisions: (userId: string, entityId: string) =>
    [...transactionKeys.revisionsRoot(userId), entityId] as const,
}

/**
 * One helper for the whole aggregate. A transaction change moves far more
 * than the list (Architecture §9: transactions, insights, budgets and
 * calendar are invalidated together): the dashboard KPIs and series
 * (insights), the budgets' spent figures and statuses, the goals' progress
 * views, the calendar day grids, the upcoming projection (a posted
 * bill stops being projected), and the health score (8.4 handoff — the
 * score's current-month components read the ledger).
 */
export function invalidateTransactions(client: QueryClient, userId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: investmentReviewKey(userId) }),
    client.invalidateQueries({ queryKey: transactionKeys.listRoot(userId) }),
    client.invalidateQueries({ queryKey: transactionKeys.spending(userId) }),
    client.invalidateQueries({ queryKey: transactionKeys.detailRoot(userId) }),
    client.invalidateQueries({ queryKey: transactionKeys.trashRoot(userId) }),
    client.invalidateQueries({
      queryKey: transactionKeys.revisionsRoot(userId),
    }),
    client.invalidateQueries({ queryKey: insightsKeys.root(userId) }),
    client.invalidateQueries({ queryKey: budgetsKeys.root(userId) }),
    client.invalidateQueries({ queryKey: goalsKeys.root(userId) }),
    client.invalidateQueries({ queryKey: upcomingKeys.root(userId) }),
    client.invalidateQueries({ queryKey: calendarKeys.root(userId) }),
    client.invalidateQueries({ queryKey: calendarDayKeys.root(userId) }),
    invalidateHealthScore(client, userId),
    invalidatePaymentCards(client, userId),
  ])
}

/** Newest-first ledger, cursor-paginated (AC3.2). */
export function transactionsQuery(userId: string, filters: ListQuery) {
  return infiniteQueryOptions({
    queryKey: transactionKeys.list(userId, filters),
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await listTransactions({
          data: { ...filters, cursor: pageParam },
          signal,
        })
      } catch (error) {
        throw new Error(
          (await readTransactionError(error, 'Could not load transactions.'))
            .message,
        )
      }
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  })
}

/** Trash pages: newest deletion first (AC3.4). */
export function transactionsTrashQuery(userId: string, filters: TrashQuery) {
  return infiniteQueryOptions({
    queryKey: transactionKeys.trash(userId, filters),
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await listTrash({
          data: { ...filters, cursor: pageParam },
          signal,
        })
      } catch (error) {
        throw new Error(
          (await readTransactionError(error, 'Could not load Trash.')).message,
        )
      }
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  })
}

/** History of one transaction, newest first (AC3.5). */
export function revisionsQuery(userId: string, transactionId: string) {
  return queryOptions({
    queryKey: transactionKeys.revisions(userId, transactionId),
    queryFn: async ({ signal }) => {
      try {
        return await listRevisions({ data: { id: transactionId }, signal })
      } catch (error) {
        throw new Error(
          (await readTransactionError(error, 'Could not load the history.'))
            .message,
        )
      }
    },
  })
}

export function recentSpendingQuery(userId: string, today: string) {
  return queryOptions({
    queryKey: [...transactionKeys.spending(userId), today],
    queryFn: ({ signal }) => getRecentSpending({ signal }),
  })
}
