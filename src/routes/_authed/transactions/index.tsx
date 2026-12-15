import { createFileRoute, Link } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'

import { authClient } from '../../../features/auth/client/auth-client'
import { TransactionsPage } from '../../../features/transactions/components/transactions-page'
import { getAppToday } from '../../../features/transactions/server/functions'
import {
  applyKindChange,
  applyMonthChange,
  clearFilters,
  encodeFilters,
  toQueryFilters,
  transactionsSearchSchema,
} from '../../../features/transactions/client/filters'
import { monthOf } from '../../../components/format'

/**
 * Transactions list (AC3.2, AC3.8, AC12.2). The URL is the state: the month
 * window (?month=YYYY-MM or a ?from/?to range — never both, mirroring the
 * contract's month-XOR-range rule), the kind, and every search filter
 * (q, amounts, categoryId/categoryIds, tags, recurring — see
 * transactionsSearchSchema). All params are optional and malformed ones
 * degrade to absent, so a stale link shows the unfiltered view. The
 * navigation semantics live in client/filters.ts (tested there); `today`
 * comes from the getAppToday server function so the browser never converts
 * an instant to a day (ADR-0006) — a local call during SSR, an RPC on client
 * navigations.
 */
export const Route = createFileRoute('/_authed/transactions/')({
  validateSearch: zodValidator(transactionsSearchSchema),
  loader: async () => ({ today: await getAppToday() }),
  component: TransactionsRoute,
})

function TransactionsRoute() {
  const { data: session } = authClient.useSession()
  const search = Route.useSearch()
  const { today } = Route.useLoaderData()
  const navigate = Route.useNavigate()

  if (!session) return null // The protected parent handles session loading.

  const currentMonth = monthOf(today)
  const filters = toQueryFilters(search, currentMonth)
  return (
    <TransactionsPage
      userId={session.user.id}
      today={today}
      month={search.month ?? currentMonth}
      filters={filters}
      onMonthChange={(next) => {
        if (
          next === search.month &&
          search.from === undefined &&
          search.to === undefined
        ) {
          return
        }
        void navigate({
          search: (previous) => applyMonthChange(previous, next, currentMonth),
          resetScroll: false,
        })
      }}
      onKindChange={(next) => {
        if (next === search.kind) return
        void navigate({
          search: (previous) => applyKindChange(previous, next),
          resetScroll: false,
        })
      }}
      onFiltersChange={(next) => {
        void navigate({
          search: encodeFilters(next),
          resetScroll: false,
        })
      }}
      onClearFilters={() => {
        void navigate({
          search: clearFilters(search),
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
