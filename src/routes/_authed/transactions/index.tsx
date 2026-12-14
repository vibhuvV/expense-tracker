import { createFileRoute, Link } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { authClient } from '../../../features/auth/client/auth-client'
import { TransactionsPage } from '../../../features/transactions/components/transactions-page'
import { getAppToday } from '../../../features/transactions/server/functions'
import {
  listQuery,
  transactionKindSchema,
} from '../../../features/transactions/schema'
import { monthOf } from '../../../components/format'

/**
 * Transactions list (AC3.2, AC3.8). The URL is the state: ?month=YYYY-MM
 * (absent = the current month) and ?kind= (absent = all). `today` comes
 * from the getAppToday server function so the browser never converts an
 * instant to a day (ADR-0006) — a local call during SSR, an RPC on client
 * navigations.
 */
export const Route = createFileRoute('/_authed/transactions/')({
  validateSearch: zodValidator(
    z.object({
      month: listQuery.shape.month.optional().catch(undefined),
      kind: transactionKindSchema.optional().catch(undefined),
      // Insight cards deep-link into a pre-filtered list (AC7.5 links).
      categoryId: listQuery.shape.categoryId
        .optional()
        .catch(undefined),
    }),
  ),
  loader: async () => ({ today: await getAppToday() }),
  component: TransactionsRoute,
})

function TransactionsRoute() {
  const { data: session } = authClient.useSession()
  const { month, kind, categoryId } = Route.useSearch()
  const { today } = Route.useLoaderData()
  const navigate = Route.useNavigate()

  if (!session) return null // The protected parent handles session loading.

  const currentMonth = monthOf(today)
  return (
    <TransactionsPage
      userId={session.user.id}
      today={today}
      month={month ?? currentMonth}
      kind={kind}
      categoryId={categoryId}
      onMonthChange={(next) => {
        if (next === month) return
        void navigate({
          // "Today" clears the param: the default month IS the URL default.
          // A card's category pre-filter belongs to the month it explained,
          // so local month navigation clears it too.
          search: (previous) => ({
            ...previous,
            month: next === currentMonth ? undefined : next,
            categoryId: undefined,
          }),
          resetScroll: false,
        })
      }}
      onKindChange={(next) => {
        if (next === kind) return
        void navigate({
          // A card's category pre-filter belongs to the kind it explained:
          // keeping it under the opposite kind tab guarantees an empty list.
          search: (previous) => ({
            ...previous,
            kind: next,
            categoryId: undefined,
          }),
          resetScroll: false,
        })
      }}
      // AC5.9: the recurring page fetches the prefill draft for this id.
      onMakeRecurring={(transaction) => {
        void navigate({ to: '/recurring', search: { draft: transaction.id } })
      }}
      trashSlot={
        <Link to="/transactions/trash" className="btn btn-ghost btn-sm">
          Trash
        </Link>
      }
    />
  )
}
