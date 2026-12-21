import type { LucideIcon } from 'lucide-react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  PiggyBank,
  ChartNoAxesCombined,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'

import { Money } from '../../../components/money'
import { formatMoney } from '../../../lib/money'
import type { CurrencyDelta, CurrencyTotal, MonthKpis } from '../schema'

/**
 * AC7.2 KPI cards. Amounts are per currency (ADR-0005): a card renders one
 * line per currency and never merges them. Deltas are month-over-month
 * changes from the read model; the ratio floats are rounded for DISPLAY
 * only (sanctioned by the schema contract) — no money arithmetic happens
 * here.
 */

function roundPercent(value: number): string {
  // Display rounding of a read-model ratio (0.2541 → '25%').
  return `${Math.round(value * 100)}%`
}

/**
 * "↑ 12%" / "↓ ₹500.00" / quiet dash when the last month had no data.
 * Colour follows the KPI's meaning: for income more is good; for expenses
 * more is bad — the same arrow is coloured by `upIsGood`.
 */
function DeltaBadge({
  delta,
  upIsGood,
}: {
  delta: CurrencyDelta
  upIsGood: boolean
}) {
  const up = delta.amountMinor > 0
  const flat = delta.amountMinor === 0
  const Icon = flat ? Minus : up ? TrendingUp : TrendingDown
  const good = flat ? null : up === upIsGood
  const change =
    delta.percent === null
      ? formatMoney(delta.amountMinor, delta.currency)
      : roundPercent(delta.percent)
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1 text-xs font-medium tabular-nums">
      <Icon
        aria-hidden="true"
        className={`size-3 ${
          good === null ? '' : good ? 'text-success' : 'text-error'
        }`}
      />
      {/* Own span so screen readers and tests see one clean value. */}
      <span>{change}</span>
      <span className="text-base-content/70">vs last month</span>
    </span>
  )
}

function MetricTitle({
  icon: Icon,
  title,
}: {
  icon: LucideIcon
  title: string
}) {
  return (
    <h3 className="flex items-center gap-2 text-sm font-medium text-base-content/80">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
        <Icon aria-hidden="true" className="size-4" />
      </span>
      {title}
    </h3>
  )
}

// Size against the available column, including when the sidebar is visible.
// Reserve space for each formatted character, including the sign and grouping.
function AmountLines({
  totals,
  signed = false,
}: {
  totals: CurrencyTotal[]
  signed?: boolean
}) {
  return (
    <div className="@container space-y-1 whitespace-nowrap font-semibold leading-tight tracking-tight">
      {totals.length === 0 && <p className="text-base-content/40">—</p>}
      {totals.map(({ currency, amountMinor }) => {
        const value = `${signed && amountMinor > 0 ? '+' : ''}${formatMoney(amountMinor, currency)}`
        return (
          <Money
            key={currency}
            value={value}
            style={{ fontSize: `min(1em, ${155 / value.length}cqi)` }}
            className={signed && amountMinor < 0 ? 'block text-error' : 'block'}
          />
        )
      })}
    </div>
  )
}

function CashFlow({
  title,
  totals,
  delta,
}: {
  title: 'Income' | 'Expenses'
  totals: CurrencyTotal[]
  delta?: CurrencyDelta
}) {
  const income = title === 'Income'
  return (
    <div className="min-w-0 space-y-2">
      <MetricTitle icon={income ? ArrowDownLeft : ArrowUpRight} title={title} />
      <div className="text-2xl">
        <AmountLines totals={totals} />
      </div>
      {delta && <DeltaBadge delta={delta} upIsGood={income} />}
    </div>
  )
}

export function KpiCards({
  kpis,
  deltas,
  investments,
  afterSpendingAndInvestments,
  onOpenInvestments,
}: {
  kpis: MonthKpis
  investments: CurrencyTotal[]
  /** FIN-01: present only after investment reporting is opted in. */
  afterSpendingAndInvestments?: CurrencyTotal[]
  onOpenInvestments?: () => void
  deltas: { income: CurrencyDelta[]; expenses: CurrencyDelta[] }
}) {
  return (
    <section
      aria-label="This month's key numbers"
      className="@container/summary"
    >
      <div className="grid gap-4 @min-[48rem]/summary:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="savings-panel flex flex-col justify-between gap-5 p-5">
          <div className="space-y-3 text-3xl">
            <MetricTitle icon={PiggyBank} title="Savings" />
            <AmountLines totals={kpis.savings} signed />
          </div>
          {afterSpendingAndInvestments && (
            // Stacked like the savings block above: AmountLines sizes its
            // text in container-query units, so its wrapper must span the
            // panel's full width — a content-sized flex cell would compute
            // a zero-height line.
            <div className="space-y-1 border-t border-white/20 pt-4">
              <h3 className="text-sm font-medium">
                After spending and investments
              </h3>
              <div className="text-lg font-semibold tabular-nums">
                <AmountLines totals={afterSpendingAndInvestments} />
              </div>
              <p className="text-xs text-white/70">
                Income left after consumption and this month's contributions —
                before goals and upcoming bills. Not your account balance.
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/20 pt-4">
            <h3 className="text-sm font-medium">Savings rate</h3>
            <div className="text-lg font-semibold tabular-nums">
              {kpis.savingsRate.length === 0 && '—'}
              {kpis.savingsRate.map(({ currency, rate }) => (
                <p key={currency}>{rate === null ? '—' : roundPercent(rate)}</p>
              ))}
            </div>
          </div>
        </div>
        <div className="surface grid min-w-0 gap-4 p-5">
          <div className="grid gap-4 @min-[30rem]/summary:grid-cols-2">
            <CashFlow
              title="Income"
              totals={kpis.income}
              delta={deltas.income[0]}
            />
            <CashFlow
              title="Expenses"
              totals={kpis.expenses}
              delta={deltas.expenses[0]}
            />
          </div>
          <div className="grid items-center gap-2 border-t border-base-300/70 pt-4 @min-[30rem]/summary:grid-cols-[auto_1fr]">
            <div>
              <MetricTitle
                icon={ChartNoAxesCombined}
                title="Monthly investments"
              />
              {onOpenInvestments ? (
                <div className="pl-10 text-xs text-base-content/70">
                  <p>Included in savings. Refunds reduce contributions.</p>
                  <button
                    type="button"
                    className="link link-primary mt-1 font-medium"
                    onClick={onOpenInvestments}
                  >
                    View investments
                  </button>
                </div>
              ) : (
                <p className="pl-10 text-xs text-base-content/70">
                  Included in expenses
                </p>
              )}
            </div>
            <div className="min-w-0 text-xl @min-[30rem]/summary:text-right">
              <AmountLines totals={investments} />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
