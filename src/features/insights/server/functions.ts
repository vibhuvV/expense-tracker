/**
 * Insights server functions — the client-facing boundary of this feature
 * (Architecture §7/§8). Literal `createServerFn` chains only: the Start
 * compiler transforms a chain when — and only when — `createServerFn(...)`
 * starts it and a simple identifier receives it.
 *
 * Both are reads with one optional month parameter; the browser sends at
 * most `{ month }` and "today" is computed HERE server-side in the signed-in
 * user's time zone (ADR-0006) — an omitted month defaults to the current
 * month in that zone. Business logic lives in queries.ts (SQL) and rules/
 * (pure); this file holds none.
 */
import { createServerFn } from '@tanstack/react-start'

import { todayIn } from '../../../lib/dates'
import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  dashboardMonthFilters,
  monthInsightsFilters,
} from '../schema'
import {
  dashboardMonth as dashboardMonthModel,
  monthInsights as monthInsightsModel,
} from './queries'
import { insightsValidator } from './validation'

export const getDashboardMonth = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(insightsValidator(dashboardMonthFilters))
  .handler(({ data, context }) => {
    const today = todayIn(context.timeZone, new Date())
    return runProtected(context.requestId, () =>
      dashboardMonthModel(context.scope, {
        month: data.month ?? today.slice(0, 7),
        today,
      }),
    )
  })

export const getMonthInsights = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(insightsValidator(monthInsightsFilters))
  .handler(({ data, context }) => {
    const today = todayIn(context.timeZone, new Date())
    return runProtected(context.requestId, () =>
      monthInsightsModel(context.scope, {
        month: data.month ?? today.slice(0, 7),
        today,
      }),
    )
  })
