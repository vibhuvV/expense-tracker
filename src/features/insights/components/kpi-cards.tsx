import type { LucideIcon } from 'lucide-react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  PiggyBank,
  Percent,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'
import type { ReactNode } from 'react'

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

function KpiCard({
  icon: Icon,
  featured,
  title,
  delta,
  upIsGood,
  children,
}: {
  featured?: boolean
  icon: LucideIcon
  title: string
  delta?: CurrencyDelta
  upIsGood?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={`surface min-w-0 p-3 sm:p-4 ${featured ? 'savings-panel' : ''}`}
    >
      <h3 className="flex items-center gap-2 text-xs font-medium text-base-content/80 sm:text-sm">
        <span className="grid size-7 shrink-0 place-items-center rounded-field bg-primary/10 text-primary">
          <Icon aria-hidden="true" className="size-4" />
        </span>
        {title}
      </h3>
      <div className="mt-3 space-y-0.5 tracking-tight tabular-nums [overflow-wrap:anywhere]">
        {children}
      </div>
      {delta ? (
        <div className="mt-2">
          <DeltaBadge delta={delta} upIsGood={upIsGood ?? true} />
        </div>
      ) : null}
    </div>
  )
}

/** One line per currency; signed savings keep formatMoney's leading minus. */
function AmountLines({
  totals,
  signed,
}: {
  totals: MonthKpis['income']
  signed?: boolean
}) {
  if (totals.length === 0) {
    return (
      <p className="block text-base font-semibold sm:text-xl xl:text-2xl text-base-content/40">
        —
      </p>
    )
  }
  return (
    <>
      {totals.map((total) => (
        <Money
          key={total.currency}
          value={`${signed && total.amountMinor > 0 ? '+' : ''}${formatMoney(total.amountMinor, total.currency)}`}
          className={`block text-base font-semibold sm:text-xl xl:text-2xl ${
            signed && total.amountMinor < 0 ? 'text-error' : ''
          }`}
        />
      ))}
    </>
  )
}

export function KpiCards({
  kpis,
  deltas,
  investments,
}: {
  kpis: MonthKpis
  investments: CurrencyTotal[]
  deltas: { income: CurrencyDelta[]; expenses: CurrencyDelta[] }
}) {
  return (
    <section
      aria-label="This month's key numbers"
      className="grid grid-cols-2 gap-3 xl:grid-cols-5"
    >
      <KpiCard
        icon={ArrowDownLeft}
        title="Income"
        delta={deltas.income[0]}
        upIsGood
      >
        <AmountLines totals={kpis.income} />
      </KpiCard>
      <KpiCard
        icon={ArrowUpRight}
        title="Expenses"
        delta={deltas.expenses[0]}
        upIsGood={false}
      >
        <AmountLines totals={kpis.expenses} />
      </KpiCard>
      <KpiCard icon={TrendingUp} title="Monthly investments">
        <AmountLines totals={investments} />
        <p className="text-xs text-base-content/70">Included in expenses</p>
      </KpiCard>
      <KpiCard featured icon={PiggyBank} title="Savings">
        <AmountLines totals={kpis.savings} signed />
      </KpiCard>
      <KpiCard icon={Percent} title="Savings rate">
        {kpis.savingsRate.length === 0 ? (
          <p className="block text-base font-semibold sm:text-xl xl:text-2xl text-base-content/40">
            —
          </p>
        ) : (
          kpis.savingsRate.map((entry) => (
            <p
              key={entry.currency}
              className="block text-base font-semibold sm:text-xl xl:text-2xl"
            >
              {entry.rate === null ? (
                <span className="text-base-content/40">—</span>
              ) : (
                // Display rounding of the read-model ratio (0.25 → '25%').
                `${Math.round(entry.rate * 100)}%`
              )}
            </p>
          ))
        )}
      </KpiCard>
    </section>
  )
}
