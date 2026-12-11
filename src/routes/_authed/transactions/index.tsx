import { createFileRoute, Link } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { authClient } from '../../../features/auth/client/auth-client'
import { TransactionsPage } from '../../../features/transactions/components/transactions-page'
import { routeToday } from '../../../features/transactions/client/today'
import {
  listQuery,
  transactionKindSchema,
} from '../../../features/transactions/schema'
import { monthOf } from '../../../components/format'

/**
 * Transactions list (AC3.2, AC3.8). The URL is the state: ?month=YYYY-MM
 * (absent = the current month, anchored by the loader's server-computed
 * today) and ?kind= (absent = all). `today` is computed in the loader —
 * on the server during SSR, per src/features/transactions/client/today.ts.
 */
export const Route = createFileRoute('/_authed/transactions/')({
  validateSearch: zodValidator(
    z.object({
      month: listQuery.shape.month.optional().catch(undefined),
      kind: transactionKindSchema.optional().catch(undefined),
    }),
  ),
  loader: () => ({ today: routeToday() }),
  component: TransactionsRoute,
})

function TransactionsRoute() {
  const { data: session } = authClient.useSession()
  const { month, kind } = Route.useSearch()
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
      onKindChange={(next) => {
        if (next === kind) return
        void navigate({
          search: (previous) => ({ ...previous, kind: next }),
          resetScroll: false,
        })
      }}
      trashSlot={
        <Link to="/transactions/trash" className="btn btn-ghost btn-sm">
          Trash
        </Link>
      }
    />
  )
}
