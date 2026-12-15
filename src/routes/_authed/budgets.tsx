import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { monthOf } from '../../components/format'
import { authClient } from '../../features/auth/client/auth-client'
import { BudgetsPage } from '../../features/budgets/components/budgets-page'
import { budgetMonthFilters } from '../../features/budgets/schema'
import { getAppToday } from '../../features/transactions/server/functions'

/**
 * The budgets page (AC8.1–AC8.6). The URL is the state: ?month=YYYY-MM
 * (absent = the current month, the server's own default). `today` comes
 * from the getAppToday server function so the browser never derives a
 * calendar day (ADR-0006); the month view arrives from the budgets
 * feature's server functions through TanStack Query.
 */
export const Route = createFileRoute('/_authed/budgets')({
  validateSearch: zodValidator(
    z.object({
      month: budgetMonthFilters.shape.month.optional().catch(undefined),
    }),
  ),
  loader: async () => {
    // `today` is a protected server function: an anonymous SSR visit cannot
    // call it (the signed-in routes' beforeLoad deliberately skips SSR), so
    // the failure is caught and the layout's client-side session guard does
    // the redirect instead — the page never renders without a real `today`.
    return { today: await getAppToday().catch(() => null) }
  },
  component: BudgetsRoute,
})

function BudgetsRoute() {
  const { data: session } = authClient.useSession()
  const { month } = Route.useSearch()
  const { today } = Route.useLoaderData()
  const navigate = Route.useNavigate()

  // No session, or the today call failed: the protected parent handles
  // session loading (and redirecting); render nothing meanwhile.
  if (!session || !today) return null

  const currentMonth = monthOf(today)
  return (
    <BudgetsPage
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
    />
  )
}
