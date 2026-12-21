import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Landmark, Sparkles, Wallet } from 'lucide-react'

import { EmptyState } from '../../../components/empty-state'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import { formatMoney } from '../../../lib/money'
import { MonthNav } from '../../../components/month-nav'
import { PageHeader } from '../../../components/page-header'
import { formatMonthHeading, monthOf } from '../../../components/format'
import { dashboardMonthQuery, monthInsightsQuery } from '../client/queries'
import type { DashboardMonth } from '../schema'
import { BudgetStrip } from './budget-strip'
import {
  CategoryChartCard,
  FixedVariableCard,
  MonthOverMonthCard,
  TrendChartCard,
} from './dashboard-charts'
import { GoalsWidget } from './goals-widget'
import { InsightCard } from './insight-card'
import { KpiCards } from './kpi-cards'
import { UpcomingBillsCard } from './upcoming-bills-card'

/**
 * AC7.6: a month with no recorded transactions gets the helpful empty
 * state (pointing at quick-add) instead of four zero KPIs and empty axes.
 * Income or expenses of ANY size counts as activity.
 */
function monthHasActivity(data: DashboardMonth): boolean {
  return (
    data.cashFlow.length > 0 ||
    data.investments.length > 0 ||
    [...data.kpis.income, ...data.kpis.expenses].some(
      (total) => total.amountMinor !== 0,
    )
  )
}

function DashboardSkeleton() {
  return (
    <div role="status" className="space-y-6">
      <span className="sr-only">Loading the dashboard…</span>
      <div className="grid gap-4 lg:grid-cols-[1fr_2fr]">
        {Array.from({ length: 2 }, (_, index) => (
          <LoadingSkeleton key={index} className="h-48 rounded-box" />
        ))}
      </div>
      <LoadingSkeleton className="h-72 rounded-box" />
      <div className="grid gap-4 lg:grid-cols-2">
        <LoadingSkeleton className="h-64 rounded-box" />
        <LoadingSkeleton className="h-64 rounded-box" />
      </div>
    </div>
  )
}

interface DashboardPageProps {
  userId: string
  /** Server-provided today (route loader) — the month anchor never derives. */
  today: string
  /** The month being viewed (URL default applied by the route). */
  month: string
  onMonthChange: (month: string) => void
  /** Route navigation callbacks (features stay router-free). */
  onOpenTransactions: (
    month: string,
    paymentMethod?: 'unknown',
    reportingClassification?: 'investment',
  ) => void
  onSeeAllBills: () => void
  onSeeAllBudgets: () => void
  onSeeAllGoals: () => void
}

/**
 * The dashboard (AC7.1–AC7.6): "where does my money go?" for any month —
 * KPI cards per currency, theme-aware Recharts figures inside a ClientOnly
 * boundary (each with an sr-only table), rule-based insight cards with
 * "Why am I seeing this?", the next bills from the upcoming projection,
 * plus the Phase 6 budget strip and savings-goals widget.
 */
export function DashboardPage({
  userId,
  today,
  month,
  onMonthChange,
  onOpenTransactions,
  onSeeAllBills,
  onSeeAllBudgets,
  onSeeAllGoals,
}: DashboardPageProps) {
  const dashboard = useQuery(dashboardMonthQuery(userId, month))
  const insights = useQuery(monthInsightsQuery(userId, month))
  const data = dashboard.data
  const empty = data !== undefined && !monthHasActivity(data)

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Where your money goes, month by month."
        actions={
          <MonthNav
            month={month}
            currentMonth={monthOf(today)}
            onChange={onMonthChange}
          />
        }
      />

      {dashboard.isPending && <DashboardSkeleton />}

      {dashboard.isError && (
        <div className="alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">{dashboard.error.message}</p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={dashboard.isFetching}
            onClick={() => void dashboard.refetch()}
          >
            Try again
          </button>
        </div>
      )}

      {data && empty && (
        <EmptyState
          icon={Wallet}
          title={`No transactions in ${formatMonthHeading(month)}`}
          body="Add an income or an expense and this page fills in — press N anywhere to quick-add, or start on the Transactions page."
          action={
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onOpenTransactions(month)}
            >
              Go to Transactions
            </button>
          }
        />
      )}

      {data && !empty && (
        <div className="space-y-6">
          <KpiCards
            kpis={data.kpis}
            deltas={data.deltas}
            investments={data.investments}
            afterSpendingAndInvestments={data.afterSpendingAndInvestments}
            onOpenInvestments={
              data.investmentReporting
                ? () => onOpenTransactions(month, undefined, 'investment')
                : undefined
            }
          />

          {data.cashFlow.length > 0 && (
            <section
              aria-labelledby="cash-flow-heading"
              className="surface p-4 sm:p-5"
            >
              <h2
                id="cash-flow-heading"
                className="flex items-center gap-2 text-sm font-semibold"
              >
                <Landmark aria-hidden="true" className="size-4 text-primary" />
                Cash & Bank flow
              </h2>
              <p className="mt-1 text-xs text-base-content/70">
                Includes card repayments. Card purchases affect cash when you
                pay the bill.
                {data.investmentReporting &&
                  ' Cash & Bank contributions reduce this recorded flow. It shows movement during the month, not your account balance.'}
              </p>
              <dl className="mt-3 divide-y divide-base-300/70">
                {data.cashFlow.map(
                  ({ currency, amountMinor, unknownExpenseCount }) => (
                    <div
                      key={currency}
                      className="flex flex-wrap items-baseline justify-between gap-2 py-1"
                    >
                      <dt className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {currency}
                        {unknownExpenseCount > 0 && (
                          <span className="badge badge-warning badge-soft badge-sm">
                            <span>Incomplete</span> · {unknownExpenseCount}{' '}
                            unassigned
                          </span>
                        )}
                      </dt>
                      <dd className="min-w-0 text-xl font-semibold tracking-tight wrap-anywhere">
                        <Money value={formatMoney(amountMinor, currency)} />
                      </dd>
                    </div>
                  ),
                )}
              </dl>
              {data.cashFlow.some((total) => total.unknownExpenseCount > 0) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs mt-2 gap-1 text-primary"
                  onClick={() => onOpenTransactions(month, 'unknown')}
                >
                  Review unassigned expenses{' '}
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </button>
              )}
            </section>
          )}

          <BudgetStrip
            userId={userId}
            month={month}
            onSeeAll={onSeeAllBudgets}
          />

          <section aria-label="Charts" className="grid gap-4 lg:grid-cols-6">
            <div className="grid gap-4 lg:col-span-4">
              <TrendChartCard series={data.series} />
            </div>
            <div className="grid gap-4 lg:col-span-2">
              <FixedVariableCard fixedVsVariable={data.fixedVsVariable} />
            </div>
            <div className="grid gap-4 lg:col-span-3">
              <CategoryChartCard categories={data.categories} />
            </div>
            <div className="grid gap-4 lg:col-span-3">
              <MonthOverMonthCard series={data.series} />
            </div>
          </section>

          <section aria-label="Insights for this month">
            <h2 className="text-lg font-semibold">Insights</h2>
            {insights.isPending && (
              <div role="status" className="mt-2">
                <span className="sr-only">Loading insights…</span>
                <LoadingSkeleton className="mt-2 h-20 rounded-box" />
                <LoadingSkeleton className="mt-2 h-20 rounded-box" />
              </div>
            )}
            {insights.isError && (
              <div className="mt-2 alert alert-error flex flex-wrap justify-between text-sm">
                <p role="alert">{insights.error.message}</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={insights.isFetching}
                  onClick={() => void insights.refetch()}
                >
                  Try again
                </button>
              </div>
            )}
            {insights.data && insights.data.cards.length === 0 && (
              <p className="mt-2 flex items-center gap-2 text-sm text-base-content/60">
                <Sparkles aria-hidden="true" className="size-4" />
                Nothing looks unusual this month.
              </p>
            )}
            {insights.data && insights.data.cards.length > 0 && (
              <ul className="mt-2 space-y-3">
                {insights.data.cards.map((card) => (
                  <li key={card.id}>
                    <InsightCard card={card} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* The goals projection is month-independent (a goal has no month),
          so the widget shows on empty and error months too. */}
      <div className="mt-6">
        <GoalsWidget userId={userId} onSeeAll={onSeeAllGoals} />
      </div>

      {/* The bills projection is month-independent (a 30-day window from the
          server's today), so it shows on empty and error months too. */}
      <div className="mt-6">
        <UpcomingBillsCard
          userId={userId}
          today={today}
          onSeeAll={onSeeAllBills}
        />
      </div>
    </>
  )
}
