import { Minus, TrendingDown, TrendingUp } from 'lucide-react'
import type { ReactNode } from 'react'

import { Money } from '../../../components/money'
import { formatMoney } from '../../../lib/money'
import type { CurrencyDelta, MonthKpis } from '../schema'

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
  const change = delta.percent === null
    ? formatMoney(delta.amountMinor, delta.currency)
    : roundPercent(delta.percent)
  return (
    <span className="badge badge-ghost badge-sm gap-0.5 font-normal">
      <Icon
        aria-hidden="true"
        className={`size-3 ${
          good === null ? '' : good ? 'text-success' : 'text-error'
        }`}
      />
      {/* Own span so screen readers and tests see one clean value. */}
      <span>{change}</span>
      <span className="text-base-content/60">vs last month</span>
    </span>
  )
}

function KpiCard({
  title,
  delta,
  upIsGood,
  children,
}: {
  title: string
  delta?: CurrencyDelta
  upIsGood?: boolean
  children: ReactNode
}) {
  return (
    <div className="rounded-box border border-base-300 p-4">
      <h3 className="text-xs font-medium text-base-content/60">{title}</h3>
      <div className="mt-1 space-y-0.5">{children}</div>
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
    return <p className="text-lg font-semibold text-base-content/40">—</p>
  }
  return (
    <>
      {totals.map((total) => (
        <Money
          key={total.currency}
          value={`${signed && total.amountMinor > 0 ? '+' : ''}${formatMoney(total.amountMinor, total.currency)}`}
          className={`text-lg font-semibold ${
            signed && total.amountMinor < 0 ? 'text-error' : ''
          }`}
        />
      ))}
    </>
  )
}

/** The four AC7.2 cards: income, expenses, savings and the savings rate. */
export function KpiCards({
  kpis,
  deltas,
}: {
  kpis: MonthKpis
  deltas: { income: CurrencyDelta[]; expenses: CurrencyDelta[] }
}) {
  return (
    <section
      aria-label="This month's key numbers"
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
    >
      <KpiCard title="Income" delta={deltas.income[0]} upIsGood>
        <AmountLines totals={kpis.income} />
      </KpiCard>
      <KpiCard title="Expenses" delta={deltas.expenses[0]} upIsGood={false}>
        <AmountLines totals={kpis.expenses} />
      </KpiCard>
      <KpiCard title="Savings">
        <AmountLines totals={kpis.savings} signed />
      </KpiCard>
      <KpiCard title="Savings rate">
        {kpis.savingsRate.length === 0 ? (
          <p className="text-lg font-semibold text-base-content/40">—</p>
        ) : (
          kpis.savingsRate.map((entry) => (
            <p key={entry.currency} className="text-lg font-semibold">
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
