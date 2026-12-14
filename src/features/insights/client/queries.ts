import { queryOptions } from '@tanstack/react-query'

import { getDashboardMonth, getMonthInsights } from '../server/functions'
import { insightsKeys } from './keys'
import { readInsightsError } from './request-error'

export { insightsKeys, invalidateInsights } from './keys'

/**
 * The dashboard month read model (AC7.2–AC7.3). The browser sends at most
 * the month — an omitted month defaults to the current month server-side
 * in the user's zone (ADR-0006).
 */
export function dashboardMonthQuery(userId: string, month?: string) {
  return queryOptions({
    queryKey: insightsKeys.dashboard(userId, month),
    queryFn: async ({ signal }) => {
      try {
        return await getDashboardMonth({
          data: month ? { month } : {},
          signal,
        })
      } catch (error) {
        throw new Error(
          (await readInsightsError(error, 'Could not load the dashboard.'))
            .message,
        )
      }
    },
  })
}

/** The month's insight cards (AC7.5). Same month contract as above. */
export function monthInsightsQuery(userId: string, month?: string) {
  return queryOptions({
    queryKey: insightsKeys.cards(userId, month),
    queryFn: async ({ signal }) => {
      try {
        return await getMonthInsights({
          data: month ? { month } : {},
          signal,
        })
      } catch (error) {
        throw new Error(
          (
            await readInsightsError(error, 'Could not load the insights.')
          ).message,
        )
      }
    },
  })
}
