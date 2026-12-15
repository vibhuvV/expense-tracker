import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { authClient } from '../../features/auth/client/auth-client'
import { NetWorthPage } from '../../features/net-worth/components/net-worth-page'
import { seriesQueryInput } from '../../features/net-worth/schema'
import { getAppToday } from '../../features/transactions/server/functions'

/**
 * The net worth page (AC10.1–AC10.6). The URL is the state: ?months=N is
 * the chart's span (absent = the server's 12-month default; the schema
 * caps at 120). `today` comes from the getAppToday server function so the
 * browser never derives a calendar day (ADR-0006); the page data arrives
 * from the net-worth feature's server functions through TanStack Query.
 */
export const Route = createFileRoute('/_authed/net-worth')({
  validateSearch: zodValidator(
    z.object({
      months: seriesQueryInput.shape.months.optional().catch(undefined),
    }),
  ),
  loader: async () => {
    // `today` is a protected server function: an anonymous SSR visit cannot
    // call it (the signed-in routes' beforeLoad deliberately skips SSR), so
    // the failure is caught and the layout's client-side session guard does
    // the redirect instead — the page never renders without a real `today`.
    return { today: await getAppToday().catch(() => null) }
  },
  component: NetWorthRoute,
})

function NetWorthRoute() {
  const { data: session } = authClient.useSession()
  const { months } = Route.useSearch()
  const { today } = Route.useLoaderData()
  const navigate = Route.useNavigate()

  // No session, or the today call failed: the protected parent handles
  // session loading (and redirecting); render nothing meanwhile.
  if (!session || !today) return null

  return (
    <NetWorthPage
      userId={session.user.id}
      today={today}
      months={months}
      onMonthsChange={(next) => {
        // Guard against the RESOLVED span: the server default (12) IS the
        // URL default, so choosing it clears the param instead of writing
        // a redundant value.
        if (next === (months ?? 12)) return
        void navigate({
          search: (previous) => ({
            ...previous,
            months: next === 12 ? undefined : next,
          }),
          resetScroll: false,
        })
      }}
    />
  )
}
