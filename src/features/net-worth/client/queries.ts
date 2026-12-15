import { queryOptions, type QueryClient } from '@tanstack/react-query'

import { invalidateHealthScore } from '../../health-score/client/keys'
import {
  getNetWorthSeries,
  listNetWorthAccountRevisions,
  listNetWorthAccounts,
  listNetWorthSnapshots,
  listNetWorthTrash,
} from '../server/functions'
import { netWorthKeys } from './keys'
import { readNetWorthError } from './request-error'

export { netWorthKeys } from './keys'

/**
 * The accounts page read model (AC10.3/AC10.6): every account with its
 * latest-snapshot balance plus the per-currency totals (archived excluded
 * from the totals). "Today" is the server's, in the user's zone (ADR-0006).
 */
export function netWorthAccountsQuery(userId: string) {
  return queryOptions({
    queryKey: netWorthKeys.accounts(userId),
    queryFn: async ({ signal }) => {
      try {
        return await listNetWorthAccounts({ signal })
      } catch (error) {
        throw new Error(
          (await readNetWorthError(error, 'Could not load the accounts.'))
            .message,
        )
      }
    },
  })
}

/**
 * The monthly as-of series for the chart (AC10.4). An omitted span uses
 * the server's default (12 whole months back from today's month).
 */
export function netWorthSeriesQuery(userId: string, months?: number) {
  return queryOptions({
    queryKey: netWorthKeys.series(userId, months),
    queryFn: async ({ signal }) => {
      try {
        return await getNetWorthSeries({
          data: months ? { months } : {},
          signal,
        })
      } catch (error) {
        throw new Error(
          (
            await readNetWorthError(
              error,
              'Could not load the net worth history.',
            )
          ).message,
        )
      }
    },
  })
}

/** AC14.2: one account's edit history, newest first (capped). */
export function accountRevisionsQuery(userId: string, accountId: string) {
  return queryOptions({
    queryKey: netWorthKeys.revisions(userId, accountId),
    queryFn: async ({ signal }) => {
      try {
        return await listNetWorthAccountRevisions({
          data: { id: accountId },
          signal,
        })
      } catch (error) {
        throw new Error(
          (await readNetWorthError(error, 'Could not load the history.'))
            .message,
        )
      }
    },
  })
}

/** AC14.1: the accounts' Trash entries (capped, newest archive first). */
export function netWorthTrashQuery(userId: string) {
  return queryOptions({
    queryKey: netWorthKeys.trash(userId),
    queryFn: async ({ signal }) => {
      try {
        return await listNetWorthTrash({ signal })
      } catch (error) {
        throw new Error(
          (
            await readNetWorthError(
              error,
              'Could not load the deleted accounts.',
            )
          ).message,
        )
      }
    },
  })
}

/**
 * One helper for the aggregate: a snapshot save (or an account
 * create/edit/archive) moves the current balances, the chart, the
 * snapshot history and the Trash together (all nested under the root),
 * plus the health score (8.4 handoff — the score's components read the
 * net-worth trajectory). Defined HERE, not in keys.ts, for the same
 * keys-stay-pure reason the recurring feature's helper moved.
 */
export function invalidateNetWorth(client: QueryClient, userId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: netWorthKeys.root(userId) }),
    invalidateHealthScore(client, userId),
  ])
}

/** The recent per-account snapshot rows (newest first, server-bounded). */
export function netWorthSnapshotsQuery(userId: string) {
  return queryOptions({
    queryKey: netWorthKeys.snapshots(userId),
    queryFn: async ({ signal }) => {
      try {
        return await listNetWorthSnapshots({ data: {}, signal })
      } catch (error) {
        throw new Error(
          (
            await readNetWorthError(
              error,
              'Could not load the snapshot history.',
            )
          ).message,
        )
      }
    },
  })
}
