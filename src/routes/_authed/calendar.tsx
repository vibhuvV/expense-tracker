import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'

import { authClient } from '../../features/auth/client/auth-client'
import { calendarSearchSchema } from '../../features/recurring/client/search'
import { CalendarPage } from '../../features/recurring/components/calendar-page'
import { getAppToday } from '../../features/transactions/server/functions'
import { monthOf } from '../../components/format'

/**
 * Upcoming-bills calendar (AC6.1–AC6.5). The URL is the state: ?month=
 * (absent = the current month, the server's own default). `today` comes
 * from the getAppToday server function so the browser never derives a
 * calendar day (ADR-0006) — the "Posts today" badge and the grid's today
 * highlight are anchored to it. Routes may compose features: the loader
 * imports the transactions feature's today function, and clicking a bill
 * navigates to the recurring page's ?rule= deep link (AC6.4).
 */
export const Route = createFileRoute('/_authed/calendar')({
  validateSearch: zodValidator(calendarSearchSchema),
  loader: async () => ({ today: await getAppToday() }),
  component: CalendarRoute,
})

function CalendarRoute() {
  const { data: session } = authClient.useSession()
  const { month } = Route.useSearch()
  const { today } = Route.useLoaderData()
  const navigate = Route.useNavigate()

  if (!session) return null // The protected parent handles session loading.

  const currentMonth = monthOf(today)
  return (
    <CalendarPage
      userId={session.user.id}
      today={today}
      month={month ?? currentMonth}
      onMonthChange={(next) => {
        if (next === month) return
        void navigate({
          // "Today" clears the param: the default month IS the URL default.
          search: (previous) => ({
            ...previous,
            month: next === currentMonth ? undefined : next,
          }),
          resetScroll: false,
        })
      }}
      onOpenRule={(ruleId) => {
        void navigate({ to: '/recurring', search: { rule: ruleId } })
      }}
    />
  )
}
