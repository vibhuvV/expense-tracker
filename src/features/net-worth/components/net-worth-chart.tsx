import {
  Area,
  ComposedChart,
  CartesianGrid,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { ClientOnly } from '../../../components/client-only'
import { compactMoney } from '../../../components/compact-money'
import { formatMonthShort } from '../../../components/format'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { useChartTheme } from '../../../hooks/use-chart-theme'
import { formatMoney } from '../../../lib/money'
import type { CurrencyTotals, SeriesPoint } from '../schema'

/* --------------------------------------------------------------------- *
 * Display-only helpers over the already-aggregated series DTOs. Nothing
 * is ever summed across currencies (ADR-0005): each currency renders as
 * its OWN chart card, INR first, extras as additional cards.
 * --------------------------------------------------------------------- */

/** The currencies a series covers, in first-seen order. */
export function currenciesOf(points: SeriesPoint[]): string[] {
  const currencies: string[] = []
  for (const point of points) {
    for (const total of point.totals) {
      if (!currencies.includes(total.currency)) currencies.push(total.currency)
    }
  }
  return currencies
}

interface SeriesRow {
  month: string
  label: string
  assets: number
  liabilities: number
  net: number
}

/** One currency's rows — totals for a month the currency didn't touch are 0. */
function seriesRows(points: SeriesPoint[], currency: string): SeriesRow[] {
  return points.map((point) => {
    const totals = point.totals.find(
      (total): total is CurrencyTotals => total.currency === currency,
    )
    return {
      month: point.month,
      label: formatMonthShort(point.month),
      assets: totals?.assetsMinor ?? 0,
      liabilities: totals?.liabilitiesMinor ?? 0,
      net: totals?.netMinor ?? 0,
    }
  })
}

/** Axis ticks stay compact (-₹15L); tooltips and tables stay exact.
 * Liabilities are entered as POSITIVE money owed, so that trace sits above
 * zero; historical rows kept the old negative-entered convention and credit
 * balances stay negative, and the net line legitimately dips below zero —
 * the compact form therefore prefixes the sign only on actual negatives
 * (dashboard-charts precedent). */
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

/** The sr-only data table (task 5.4 pattern): the chart's text equivalent,
 * rendered OUTSIDE the ClientOnly boundary so it exists without JS. */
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

const AXIS_TICK = { fontSize: 11 } as const

/**
 * AC10.4: net worth over time — assets, liabilities and net as-of each
 * month's end, one chart PER CURRENCY (never merged axes). Colours come
 * from the daisyUI theme via useChartTheme, so light and dark both read.
 */
export function NetWorthChartCard({ points }: { points: SeriesPoint[] }) {
  const theme = useChartTheme()
  const currencies = currenciesOf(points)
  if (currencies.length === 0) return null
  return (
    <>
      {currencies.map((currency) => {
        const rows = seriesRows(points, currency)
        const suffix = currencies.length > 1 ? ` (${currency})` : ''
        const title = `Net worth over time${suffix}`
        return (
          <div key={currency} className="mt-4">
            {currencies.length > 1 && (
              <h3 className="text-sm font-semibold">{currency}</h3>
            )}
            <HiddenTable
              caption={`${title}. Exact monthly amounts as of each month's end.`}
              head={['Month', 'Assets', 'Liabilities', 'Net']}
              rows={rows.map((row) => [
                formatMonthShort(row.month),
                formatMoney(row.assets, currency),
                formatMoney(row.liabilities, currency),
                formatMoney(row.net, currency),
              ])}
            />
            <div className="mt-3">
              <ClientOnly
                fallback={<LoadingSkeleton className="h-56 w-full" />}
              >
                <ResponsiveContainer width="100%" height={224}>
                  <ComposedChart
                    data={rows}
                    margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
                  >
                    <CartesianGrid
                      stroke={theme.grid}
                      strokeDasharray="3 4"
                      vertical={false}
                    />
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
                      formatter={(label) => (
                        <span style={{ color: theme.text }}>{label}</span>
                      )}
                      wrapperStyle={{ fontSize: 12 }}
                    />
                    <Area
                      dataKey="assets"
                      name="Assets"
                      stroke={theme.success}
                      fill={theme.success}
                      fillOpacity={0.08}
                      strokeWidth={1.75}
                      dot={rows.length === 1}
                      type="monotone"
                    />
                    <Area
                      dataKey="liabilities"
                      name="Liabilities"
                      stroke={theme.error}
                      fill={theme.error}
                      fillOpacity={0.08}
                      strokeWidth={1.75}
                      dot={rows.length === 1}
                      type="monotone"
                    />
                    <Line
                      dataKey="net"
                      name="Net worth"
                      stroke={theme.primary}
                      strokeWidth={3}
                      dot={
                        rows.length === 1
                          ? { r: 4, fill: theme.primary }
                          : false
                      }
                      type="monotone"
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </ClientOnly>
            </div>
          </div>
        )
      })}
    </>
  )
}
