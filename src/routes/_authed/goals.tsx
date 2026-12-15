import { createFileRoute } from '@tanstack/react-router'

import { authClient } from '../../features/auth/client/auth-client'
import { GoalsPage } from '../../features/goals/components/goals-page'
import { getAppToday } from '../../features/transactions/server/functions'

/**
 * The goals page (AC11.1–AC11.3). `today` comes from the getAppToday
 * server function so the browser never derives a calendar day (ADR-0006)
 * — the goals read model uses the server's own today for the required
 * monthly saving; this one anchors the dialogs' date fields.
 */
export const Route = createFileRoute('/_authed/goals')({
  loader: async () => {
    // Same anonymous-visit guard as the dashboard and budgets routes: an
    // SSR hit without a session cannot call the protected function, so the
    // failure is caught and the layout's client-side guard redirects.
    return { today: await getAppToday().catch(() => null) }
  },
  component: GoalsRoute,
})

function GoalsRoute() {
  const { data: session } = authClient.useSession()
  const { today } = Route.useLoaderData()

  // No session, or the today call failed: the protected parent handles
  // session loading (and redirecting); render nothing meanwhile.
  if (!session || !today) return null

  return <GoalsPage userId={session.user.id} today={today} />
}
