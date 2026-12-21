import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { monthOf } from '../../components/format'
import { authClient } from '../../features/auth/client/auth-client'
import { HealthScoreCard } from '../../features/health-score/components/health-score-card'
import { DashboardPage } from '../../features/insights/components/dashboard-page'
import { dashboardMonthFilters } from '../../features/insights/schema'
import { getAppToday } from '../../features/transactions/server/functions'

/**
 * The dashboard (AC7.1–AC7.6). The URL is the state: ?month=YYYY-MM
 * (absent = the current month, the server's own default). `today` comes
 * from the getAppToday server function so the browser never derives a
 * calendar day (ADR-0006); the read models and insight cards arrive from
 * the insights feature's server functions through TanStack Query.
 */
export const Route = createFileRoute('/_authed/dashboard')({
  validateSearch: zodValidator(
    z.object({
      month: dashboardMonthFilters.shape.month.optional().catch(undefined),
    }),
  ),
  loader: async () => {
    // `today` is a protected server function: an anonymous SSR visit cannot
    // call it (the signed-in routes' beforeLoad deliberately skips SSR), so
    // the failure is caught and the layout's client-side session guard does
    // the redirect instead — the page never renders without a real `today`.
    return { today: await getAppToday().catch(() => null) }
  },
  component: DashboardRoute,
})

function DashboardRoute() {
  const { data: session } = authClient.useSession()
  const { month } = Route.useSearch()
  const { today } = Route.useLoaderData()
  const navigate = Route.useNavigate()

  // No session, or the today call failed: the protected parent handles
  // session loading (and redirecting); render nothing meanwhile.
  if (!session || !today) return null

  const currentMonth = monthOf(today)
  return (
    <>
      <DashboardPage
        userId={session.user.id}
        today={today}
        month={month ?? currentMonth}
        onMonthChange={(next) => {
          // Guard against the RESOLVED month: clicking "Today" while the URL
          // already carries (or defaults to) the current month must not
          // trigger a redundant navigation.
          if (next === (month ?? currentMonth)) return
          void navigate({
            // "Today" clears the param: the default month IS the URL default.
            search: (previous) => ({
              ...previous,
              month: next === currentMonth ? undefined : next,
            }),
            resetScroll: false,
          })
        }}
        onOpenTransactions={(
          target,
          paymentMethod,
          reportingClassification,
        ) => {
          void navigate({
            to: '/transactions',
            // The default month stays the URL default there too.
            search: {
              month: target === currentMonth ? undefined : target,
              paymentMethod,
              reportingClassification,
            },
          })
        }}
        onSeeAllBills={() => {
          void navigate({ to: '/calendar' })
        }}
        onSeeAllBudgets={() => {
          void navigate({ to: '/budgets' })
        }}
        onSeeAllGoals={() => {
          void navigate({ to: '/goals' })
        }}
      />
      {/* The health score is month-independent (the server always scores
          the user's current month, ADR-0006), so it renders as a peer below
          the dashboard's month widgets — on empty and error months too, so
          a low-data new user always sees their neutral-50 ring (AC16.2). */}
      <div className="mt-6">
        <HealthScoreCard userId={session.user.id} />
      </div>
    </>
  )
}
