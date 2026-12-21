import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'

import { authClient } from '../../features/auth/client/auth-client'
import { recurringSearchSchema } from '../../features/recurring/client/search'
import { RecurringPage } from '../../features/recurring/components/recurring-page'
import { getAppToday } from '../../features/transactions/server/functions'

/**
 * Recurring rules (AC5.5–AC5.10). The URL is the state: ?status= (absent =
 * every status), ?draft=<transactionId> (AC5.9 "Make recurring" prefill)
 * and ?rule=<ruleId> (AC6.4 calendar deep link). `today` comes from the
 * getAppToday server function so the browser never derives a calendar day
 * (ADR-0006) — a local call during SSR, an RPC on client navigations.
 */
export const Route = createFileRoute('/_authed/recurring')({
  validateSearch: zodValidator(recurringSearchSchema),
  loader: async () => ({ today: await getAppToday() }),
  component: RecurringRoute,
})

function RecurringRoute() {
  const { data: session } = authClient.useSession()
  const { status, draft, rule, investmentsOnly } = Route.useSearch()
  const { today } = Route.useLoaderData()
  const navigate = Route.useNavigate()

  if (!session) return null // The protected parent handles session loading.

  return (
    <RecurringPage
      userId={session.user.id}
      today={today}
      status={status}
      investmentsOnly={investmentsOnly}
      onInvestmentsChange={(checked) => {
        void navigate({
          search: (previous) => ({
            ...previous,
            investmentsOnly: checked ? true : undefined,
          }),
          resetScroll: false,
        })
      }}
      onStatusChange={(next) => {
        if (next === status) return
        void navigate({
          // "All" clears the param: the default IS the URL default.
          search: (previous) => ({ ...previous, status: next }),
          resetScroll: false,
        })
      }}
      draftTransactionId={draft}
      onDraftConsumed={() => {
        void navigate({
          search: (previous) => ({ ...previous, draft: undefined }),
          resetScroll: false,
        })
      }}
      openRuleId={rule}
      onOpenRuleConsumed={() => {
        void navigate({
          search: (previous) => ({ ...previous, rule: undefined }),
          resetScroll: false,
        })
      }}
    />
  )
}
