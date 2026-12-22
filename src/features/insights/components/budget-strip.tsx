import { useQuery } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { useId } from 'react'

import { formatMonthHeading } from '../../../components/format'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import { formatMoney } from '../../../lib/money'
import { getCategoryIcon } from '../../categories/client/appearance'
import { budgetMonthQuery } from '../../budgets/client/queries'
import { BUDGET_STATUS_STYLES } from '../../budgets/components/budget-status'

/**
 * AC8 dashboard widget: compact per-category budget progress for the
 * month being viewed (defaults to the current month, like every other
 * dashboard read model — the same cached query the budgets page uses).
 * Hidden entirely while the month has no budgets; the destination for
 * "manage" is supplied by the route (features stay router-free).
 */
export function BudgetStrip({
  userId,
  month,
  onSeeAll,
}: {
  userId: string
  month: string
  onSeeAll: () => void
}) {
  const id = useId()
  const query = useQuery(budgetMonthQuery(userId, month))
  const budgets = query.data?.budgets ?? []

  // No budgets this month → no strip (the budgets page owns the invite).
  if (query.isSuccess && budgets.length === 0) return null

  return (
    <section
      aria-label={`Budgets for ${formatMonthHeading(month)}`}
      className="surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Budgets</h3>
        <button
          type="button"
          className="btn btn-ghost btn-xs gap-1 text-primary"
          onClick={onSeeAll}
        >
          <Wallet aria-hidden="true" className="size-3.5" />
          Manage budgets
        </button>
      </div>

      {query.isPending && (
        <div role="status" className="mt-3">
          <span className="sr-only">Loading budgets…</span>
          <LoadingSkeleton className="h-4 w-2/3" />
          <LoadingSkeleton className="mt-2 h-4 w-3/5" />
          <LoadingSkeleton className="mt-2 h-4 w-1/2" />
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

      {budgets.length > 0 && (
        <ul className="mt-1 divide-y divide-base-300">
          {budgets.map((budget) => {
            const status = BUDGET_STATUS_STYLES[budget.status]
            const appearance = getCategoryIcon(budget.categoryIcon)
            return (
              <li key={budget.id} className="flex items-center gap-3 py-2.5">
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: budget.categoryColor }}
                  className="size-2.5 shrink-0 rounded-full ring-1 ring-base-content/20"
                />
                <span className="sr-only">
                  Icon: {appearance?.label ?? budget.categoryIcon}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium">
                      {budget.categoryName}
                    </span>
                    <span className="shrink-0 text-xs text-base-content/60 tabular-nums">
                      <Money
                        value={formatMoney(budget.spentMinor, budget.currency)}
                        className="text-base-content"
                      />{' '}
                      /{' '}
                      <Money
                        value={formatMoney(budget.budgetMinor, budget.currency)}
                      />
                    </span>
                  </div>
                  {/* Integer minor units in, browser-computed fill out —
                      the ratio never becomes client-side float math. */}
                  <progress
                    id={`${id}-${budget.id}`}
                    className={`progress mt-1 h-1 ${status.bar}`}
                    value={budget.spentMinor}
                    max={budget.budgetMinor}
                    aria-label={`${budget.categoryName}: ${status.label}`}
                  />
                  {/* BUD-01 (AC8.9): the period context the fraction needs —
                      a rollover fraction includes carried-in allowance, an
                      annual one measures the year to date (only when the
                      carry is non-zero; monthly rows keep the bare line). */}
                  {budget.periodKind === 'rollover' &&
                    (budget.carryInMinor ?? 0) > 0 && (
                      <p className="text-xs text-base-content/60">
                        includes{' '}
                        {formatMoney(budget.carryInMinor ?? 0, budget.currency)}{' '}
                        carried in
                      </p>
                    )}
                  {budget.periodKind === 'annual' && (
                    <p className="text-xs text-base-content/60">year to date</p>
                  )}
                </div>
                <span
                  className={`badge badge-xs shrink-0 ${status.badge}`}
                  aria-hidden="true"
                >
                  {status.label}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
