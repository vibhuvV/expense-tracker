import { InvestmentBadge } from '../../../components/investment-badge'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays } from 'lucide-react'

import { formatDay, formatDayHeading } from '../../../components/format'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import { useDateFormat } from '../../../hooks/use-date-format'
import { addDays } from '../../../lib/dates'
import { formatMoney } from '../../../lib/money'
import { upcomingBillsQuery } from '../../recurring/client/queries'

/**
 * AC7 dashboard widget: the next few bills from the recurring feature's
 * upcoming projection (the same cached read model the calendar page uses —
 * the 30-day window starts at the server's today and ignores the viewed
 * month, so the query is month-less). The destination for "see all" is
 * supplied by the route (features stay router-free).
 */
export function UpcomingBillsCard({
  userId,
  today,
  onSeeAll,
}: {
  userId: string
  /** Server-provided today (route loader) — badges never guess the day. */
  today: string
  onSeeAll: () => void
}) {
  const style = useDateFormat()
  const query = useQuery(upcomingBillsQuery(userId))
  const items = query.data?.items.slice(0, 4) ?? []

  return (
    <section aria-label="Upcoming bills" className="surface p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Upcoming bills</h3>
        {query.data && items.length > 0 ? (
          <p className="text-xs text-base-content/60 tabular-nums">
            Due by {formatDay(addDays(today, 29), style)}
          </p>
        ) : null}
      </div>

      {query.isPending && (
        <div role="status" className="mt-3">
          <span className="sr-only">Loading upcoming bills…</span>
          <LoadingSkeleton className="h-4 w-2/3" />
          <LoadingSkeleton className="mt-2 h-4 w-1/2" />
          <LoadingSkeleton className="mt-2 h-4 w-3/5" />
        </div>
      )}
      {query.isError && (
        <div className="mt-3 alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">{query.error.message}</p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </div>
      )}
      {query.isSuccess && items.length === 0 && (
        <p className="mt-3 text-sm text-base-content/60">
          Nothing posts in the next 30 days. Schedule a rule on the Recurring
          page and it will show up here.
        </p>
      )}

      {items.length > 0 && (
        <>
          <ul className="mt-2 divide-y divide-base-300">
            {items.map((bill) => (
              <li
                key={`${bill.ruleId}-${bill.dueDate}`}
                className="flex items-center gap-3 py-2.5"
              >
                <span
                  aria-hidden="true"
                  style={{
                    backgroundColor: bill.categoryColor || undefined,
                  }}
                  className="size-2.5 shrink-0 rounded-full ring-1 ring-base-content/20"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {bill.title} {bill.isInvestment && <InvestmentBadge />}
                  </span>
                  <span className="block truncate text-xs text-base-content/60">
                    {formatDayHeading(bill.dueDate, today, style)}
                    {bill.postsToday
                      ? ' · Posts today'
                      : ` · In ${bill.daysUntil} ${
                          bill.daysUntil === 1 ? 'day' : 'days'
                        }`}
                  </span>
                </span>
                <Money
                  value={`${bill.kind === 'income' ? '+' : ''}${formatMoney(bill.amountMinor, bill.currency)}`}
                  className={`shrink-0 text-sm font-medium ${
                    bill.kind === 'income' ? 'text-success' : ''
                  }`}
                />
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn btn-ghost btn-xs mt-2 gap-1 text-primary"
            onClick={onSeeAll}
          >
            <CalendarDays aria-hidden="true" className="size-3.5" />
            See all on the calendar
          </button>
        </>
      )}
    </section>
  )
}
