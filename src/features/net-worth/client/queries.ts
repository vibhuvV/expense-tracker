import { queryOptions } from '@tanstack/react-query'

import {
  getNetWorthSeries,
  listNetWorthAccounts,
  listNetWorthSnapshots,
} from '../server/functions'
import { netWorthKeys } from './keys'
import { readNetWorthError } from './request-error'

export { invalidateNetWorth, netWorthKeys } from './keys'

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
          (
            await readNetWorthError(error, 'Could not load the accounts.')
          ).message,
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
            await readNetWorthError(error, 'Could not load the net worth history.')
          ).message,
        )
      }
    },
  })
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
            await readNetWorthError(error, 'Could not load the snapshot history.')
          ).message,
        )
      }
    },
  })
}
