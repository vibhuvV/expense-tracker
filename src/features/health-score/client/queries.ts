import { queryOptions } from '@tanstack/react-query'

import { getHealthScore } from '../server/functions'
import { healthScoreKeys } from './keys'
import { readHealthScoreError } from './request-error'

/**
 * The financial health score (AC16.1–AC16.2). The server function takes
 * NO client input — the score month is the user's current month computed
 * server-side (ADR-0006) — so there is nothing to pass but the signal.
 * Stale/refetch behaviour follows the dashboard's month-scoped queries:
 * the app-wide defaults (30 s staleTime, no refetch on focus).
 */
export function healthScoreQuery(userId: string) {
  return queryOptions({
    queryKey: healthScoreKeys.score(userId),
    queryFn: async ({ signal }) => {
      try {
        return await getHealthScore({ signal })
      } catch (error) {
        throw new Error(
          (
            await readHealthScoreError(
              error,
              'Could not load the health score.',
            )
          ).message,
        )
      }
    },
  })
}
