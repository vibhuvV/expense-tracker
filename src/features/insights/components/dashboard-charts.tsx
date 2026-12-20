import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { ReactNode } from 'react'

import { ClientOnly } from '../../../components/client-only'
import { formatMonthShort } from '../../../components/format'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { compactMoney } from '../../../components/compact-money'
import { useChartTheme } from '../../../hooks/use-chart-theme'
import { formatMoney, sumMinor } from '../../../lib/money'
import type {
  CurrencyTotal,
  DashboardMonth,
  FixedVsVariable,
  SeriesMonth,
} from '../schema'

/* --------------------------------------------------------------------- *
 * Small pure helpers — display-only grouping of already-aggregated DTOs.
 * No totals are ever computed across currencies (ADR-0005): every chart
 * renders per currency, and savings is income − expenses WITHIN one
 * currency, guarded by sumMinor like every other money step.
 * --------------------------------------------------------------------- */

/** currency → minor units, folding the (rarely >1) entries per currency. */
function byCurrency(totals: CurrencyTotal[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const total of totals) {
    const existing = map.get(total.currency) ?? 0
    map.set(total.currency, sumMinor(existing, total.amountMinor))
  }
  return map
}

/** The currencies a chart must show, in first-seen order. */
function currenciesOf(totalsLists: CurrencyTotal[][]): string[] {
  const currencies: string[] = []
  for (const list of totalsLists) {
    for (const total of list) {
      if (!currencies.includes(total.currency)) currencies.push(total.currency)
    }
  }
  return currencies
}

interface SeriesRow {
  month: string
  label: string
  income: number
  expenses: number
  savings: number
}

/** One currency's rows for the 12-month series (savings derived for display). */
function seriesRows(months: SeriesMonth[], currency: string): SeriesRow[] {
  return months.map((entry) => {
    const income = byCurrency(entry.income).get(currency) ?? 0
    const expenses = byCurrency(entry.expenses).get(currency) ?? 0
    return {
      month: entry.month,
      label: formatMonthShort(entry.month),
      income,
      expenses,
      savings: sumMinor(income, -expenses),
    }
  })
}

/** Axis ticks stay compact (₹15k); tooltips and tables stay exact. Negative
 * domains (savings below zero) compact the absolute value and take the sign
 * as a prefix — auto-scaled ticks are often fractional, and the full
 * formatted negative ('-₹15,000.00') would overflow the axis gutter. */
function axisMoney(value: unknown, currency: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  const rounded = Math.round(value)
  return rounded < 0
    ? `-${compactMoney(-rounded, currency)}`
    : compactMoney(rounded, currency)
}

function exactMoney(value: unknown, currency: string): string {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? formatMoney(value, currency)
    : ''
}

/* --------------------------------------------------------------------- *
 * Card chrome + the visually hidden text equivalent (task 5.4).
 * --------------------------------------------------------------------- */

function ChartCard({
  title,
  description,
  table,
  children,
}: {
  title: string
  description?: string
  /** The sr-only table equivalent; rendered OUTSIDE the ClientOnly boundary. */
  table: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-label={title} className="surface p-4 sm:p-5">
      <h3 className="text-sm font-semibold">{title}</h3>
      {description ? (
        <p className="mt-0.5 text-xs text-base-content/60">{description}</p>
      ) : null}
      {table}
      <div className="mt-3">
        <ClientOnly fallback={<LoadingSkeleton className="h-56 w-full" />}>
          {children}
        </ClientOnly>
      </div>
    </section>
  )
}

function HiddenTable({
  caption,
  head,
  rows,
}: {
  caption: string
  head: string[]
  rows: string[][]
}) {
  return (
    // The sr-only DIV does the clipping: a table ignores `width: 1px`
    // (its intrinsic width wins), so without this wrapper the hidden
    // table would stretch the page at phone widths.
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, rowIndex) => (
            <tr key={rowIndex}>
              {cells.map((cell, cellIndex) => (
                <td key={cellIndex}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Shared tooltip: theme-aware card, exact amounts, decorative colour dots. */
function ChartTooltip({
  active,
  payload,
  label,
  currency,
}: {
  active?: boolean
  payload?: ReadonlyArray<{
    name?: unknown
    value?: unknown
    color?: unknown
  }>
  label?: unknown
  currency: string
}) {
  if (!active || !payload || payload.length === 0) return null
  return (
    <div className="rounded-field border border-base-300 bg-base-100 px-3 py-2 text-xs shadow-md">
      <p className="font-medium">{String(label ?? '')}</p>
      <ul className="mt-1 space-y-0.5">
        {payload.map((entry, index) => (
          <li key={index} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              style={{
                backgroundColor:
                  typeof entry.color === 'string' ? entry.color : undefined,
              }}
              className="size-2 shrink-0 rounded-full"
            />
            <span className="text-base-content/70">
              {String(entry.name ?? '')}
            </span>
            <span className="ml-auto pl-3 font-medium tabular-nums">
              {exactMoney(entry.value, currency)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const AXIS_TICK = { fontSize: 11 } as const

/* --------------------------------------------------------------------- *
 * AC7.3 chart cards. Each one renders PER CURRENCY (INR is the expected
 * single currency, but multiple currencies produce stacked charts, never
 * merged axes), and each pairs the Recharts figure with an sr-only table.
 * --------------------------------------------------------------------- */

/** Income vs expenses vs savings over the 12 months ending at `month`. */
export function TrendChartCard({
  series,
}: {
  series: DashboardMonth['series']
}) {
  const theme = useChartTheme()
  const months = series.months
  const currencies = currenciesOf([
    ...months.map((entry) => entry.income),
    ...months.map((entry) => entry.expenses),
  ])
  const last = months.at(-1)
  if (currencies.length === 0 || !last) return null
  return (
    <>
      {currencies.map((currency) => {
        const rows = seriesRows(months, currency)
        const suffix = currencies.length > 1 ? ` (${currency})` : ''
        const title = `Income, expenses and savings — last 12 months${suffix}`
        return (
          <ChartCard
            key={currency}
            title={title}
            description={`Ending ${formatMonthShort(last.month)}`}
            table={
              <HiddenTable
                caption={`${title}. Exact monthly amounts.`}
                head={['Month', 'Income', 'Expenses', 'Savings']}
                rows={rows.map((row) => [
                  formatMonthShort(row.month),
                  formatMoney(row.income, currency),
                  formatMoney(row.expenses, currency),
                  formatMoney(row.savings, currency),
                ])}
              />
            }
          >
            <ResponsiveContainer width="100%" height={260}>
              <ComposedChart
                data={rows}
                margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
              >
                <CartesianGrid stroke={theme.grid} vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ ...AXIS_TICK, fill: theme.text }}
                  tickLine={false}
                  axisLine={{ stroke: theme.grid }}
                  interval="preserveStartEnd"
                />
                <YAxis
                  width={56}
                  tick={{ ...AXIS_TICK, fill: theme.text }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value) => axisMoney(value, currency)}
                />
                <Tooltip
                  content={(props) => (
                    <ChartTooltip {...props} currency={currency} />
                  )}
                />
                <Legend
                  iconType="circle"
                  iconSize={8}
                  wrapperStyle={{ fontSize: 12 }}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="income"
                  name="Income"
                  fill={theme.success}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={18}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="expenses"
                  name="Expenses"
                  fill={theme.error}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={18}
                />
                <Line
                  isAnimationActive={false}
                  dataKey="savings"
                  name="Savings"
                  stroke={theme.primary}
                  strokeWidth={2}
                  dot={false}
                  type="monotone"
                />
              </ComposedChart>
            </ResponsiveContainer>
          </ChartCard>
        )
      })}
    </>
  )
}

/** Spending by category: top 8 slices plus the Other bucket, as bars. */
export function CategoryChartCard({
  categories,
}: {
  categories: DashboardMonth['categories']
}) {
  const theme = useChartTheme()
  // Slices carry their own currency; Other is per-currency totals.
  const currencies = currenciesOf([
    ...categories.slices.map((slice) => [slice]),
    categories.other,
  ])
  if (currencies.length === 0) return null
  return (
    <>
      {currencies.map((currency) => {
        const slices = categories.slices.filter(
          (slice) => slice.currency === currency,
        )
        const other = byCurrency(categories.other).get(currency) ?? 0
        const total = byCurrency(categories.totals).get(currency) ?? 0
        const rows = [
          ...slices.map((slice) => ({
            // Stable React key even when two categories display alike.
            id: slice.categoryId,
            name:
              slice.categoryName.length > 12
                ? `${slice.categoryName.slice(0, 11)}…`
                : slice.categoryName,
            full: slice.categoryName,
            amount: slice.amountMinor,
            share: slice.sharePercent,
            fill: slice.categoryColor,
          })),
          ...(other !== 0
            ? [
                {
                  id: 'other',
                  name: 'Other',
                  full: 'Everything beyond the top 8',
                  amount: other,
                  share: total > 0 ? other / total : 0,
                  fill: theme.secondary,
                },
              ]
            : []),
        ]
        if (rows.length === 0) return null
        const suffix = currencies.length > 1 ? ` (${currency})` : ''
        const title = `Spending by category${suffix}`
        return (
          <ChartCard
            key={currency}
            title={title}
            description="Top 8 categories; smaller ones fold into Other."
            table={
              <HiddenTable
                caption={`${title}. Exact amounts and shares of the month's expenses.`}
                head={['Category', 'Share', 'Amount']}
                rows={rows.map((row) => [
                  row.full,
                  total > 0 ? `${Math.round(row.share * 100)}%` : '—',
                  formatMoney(row.amount, currency),
                ])}
              />
            }
          >
            <ResponsiveContainer
              width="100%"
              height={Math.max(200, rows.length * 34 + 40)}
            >
              <BarChart
                data={rows}
                layout="vertical"
                margin={{ top: 4, right: 12, bottom: 0, left: 0 }}
              >
                <CartesianGrid stroke={theme.grid} horizontal={false} />
                <XAxis
                  type="number"
                  tick={{ ...AXIS_TICK, fill: theme.text }}
                  tickLine={false}
                  axisLine={{ stroke: theme.grid }}
                  tickFormatter={(value) => axisMoney(value, currency)}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={104}
                  tick={{ ...AXIS_TICK, fill: theme.text }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip
                  content={(props) => (
                    <ChartTooltip {...props} currency={currency} />
                  )}
                  cursor={{ fill: theme.grid, fillOpacity: 0.3 }}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="amount"
                  name="Spent"
                  radius={[0, 3, 3, 0]}
                  maxBarSize={18}
                >
                  {rows.map((row) => (
                    <Cell key={row.id} fill={row.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>
        )
      })}
    </>
  )
}

/** Month-over-month: this month vs last month, income and expenses. */
export function MonthOverMonthCard({
  series,
}: {
  series: DashboardMonth['series']
}) {
  const theme = useChartTheme()
  const months = series.months
  const previous = months.at(-2)
  const current = months.at(-1)
  if (!previous || !current) return null
  const currencies = currenciesOf([
    previous.income,
    previous.expenses,
    current.income,
    current.expenses,
  ])
  if (currencies.length === 0) return null
  return (
    <>
      {currencies.map((currency) => {
        const rows = [
          {
            metric: 'Income',
            lastMonth: byCurrency(previous.income).get(currency) ?? 0,
            thisMonth: byCurrency(current.income).get(currency) ?? 0,
          },
          {
            metric: 'Expenses',
            lastMonth: byCurrency(previous.expenses).get(currency) ?? 0,
            thisMonth: byCurrency(current.expenses).get(currency) ?? 0,
          },
        ]
        const suffix = currencies.length > 1 ? ` (${currency})` : ''
        const title = `This month vs last month${suffix}`
        return (
          <ChartCard
            key={currency}
            title={title}
            description={`${formatMonthShort(current.month)} against ${formatMonthShort(previous.month)}.`}
            table={
              <HiddenTable
                caption={`${title}. Exact amounts.`}
                head={[
                  '',
                  formatMonthShort(previous.month),
                  formatMonthShort(current.month),
                ]}
                rows={rows.map((row) => [
                  row.metric,
                  formatMoney(row.lastMonth, currency),
                  formatMoney(row.thisMonth, currency),
                ])}
              />
            }
          >
            <ResponsiveContainer width="100%" height={200}>
              <BarChart
                data={rows}
                margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
              >
                <CartesianGrid stroke={theme.grid} vertical={false} />
                <XAxis
                  dataKey="metric"
                  tick={{ ...AXIS_TICK, fill: theme.text }}
                  tickLine={false}
                  axisLine={{ stroke: theme.grid }}
                />
                <YAxis
                  width={56}
                  tick={{ ...AXIS_TICK, fill: theme.text }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value) => axisMoney(value, currency)}
                />
                <Tooltip
                  content={(props) => (
                    <ChartTooltip {...props} currency={currency} />
                  )}
                  cursor={{ fill: theme.grid, fillOpacity: 0.3 }}
                />
                <Legend
                  iconType="circle"
                  iconSize={8}
                  wrapperStyle={{ fontSize: 12 }}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="lastMonth"
                  name={`Last month (${formatMonthShort(previous.month)})`}
                  fill={theme.secondary}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={28}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="thisMonth"
                  name={`This month (${formatMonthShort(current.month)})`}
                  fill={theme.primary}
                  radius={[3, 3, 0, 0]}
                  maxBarSize={28}
                />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>
        )
      })}
    </>
  )
}

/** Fixed vs variable spending, including signed refunds. */
export function FixedVariableCard({
  fixedVsVariable,
}: {
  fixedVsVariable: FixedVsVariable
}) {
  const theme = useChartTheme()
  const currencies = currenciesOf([
    fixedVsVariable.fixed,
    fixedVsVariable.variable,
  ])
  if (currencies.length === 0) return null
  return (
    <>
      {currencies.map((currency) => {
        const fixed = byCurrency(fixedVsVariable.fixed).get(currency) ?? 0
        const variable = byCurrency(fixedVsVariable.variable).get(currency) ?? 0
        if (fixed === 0 && variable === 0) return null
        const rows = [
          { name: 'Fixed', amount: fixed, fill: theme.accent },
          { name: 'Variable', amount: variable, fill: theme.secondary },
        ]
        const suffix = currencies.length > 1 ? ` (${currency})` : ''
        const title = `Fixed vs variable spending${suffix}`
        if (fixed < 0 || variable < 0) {
          // Pie slices cannot represent a refund that makes a bucket negative.
          return (
            <section
              key={currency}
              aria-label={title}
              className="surface p-4 sm:p-5"
            >
              <h3 className="text-sm font-semibold">{title}</h3>
              <dl className="mt-3 space-y-2 text-sm">
                {rows.map(({ name, amount }) => (
                  <div key={name} className="flex justify-between gap-3">
                    <dt>{name}</dt>
                    <dd className="tabular-nums">
                      {formatMoney(amount, currency)}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )
        }
        return (
          <ChartCard
            key={currency}
            title={title}
            description="Fixed = recurring rules and fixed-cost categories."
            table={
              <HiddenTable
                caption={`${title}. Exact amounts.`}
                head={['Type', 'Amount']}
                rows={rows.map((row) => [
                  row.name,
                  formatMoney(row.amount, currency),
                ])}
              />
            }
          >
            <ResponsiveContainer width="100%" height={260}>
              <PieChart>
                <Pie
                  isAnimationActive={false}
                  data={rows}
                  dataKey="amount"
                  nameKey="name"
                  innerRadius="58%"
                  outerRadius="85%"
                  paddingAngle={2}
                  strokeWidth={0}
                >
                  {rows.map((row) => (
                    <Cell key={row.name} fill={row.fill} />
                  ))}
                </Pie>
                <Tooltip
                  content={(props) => (
                    <ChartTooltip {...props} currency={currency} />
                  )}
                />
                <Legend
                  iconType="circle"
                  iconSize={8}
                  wrapperStyle={{ fontSize: 12 }}
                />
              </PieChart>
            </ResponsiveContainer>
          </ChartCard>
        )
      })}
    </>
  )
}
