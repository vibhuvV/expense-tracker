import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { ClientOnly } from '../../../components/client-only'
import { compactMoney } from '../../../components/compact-money'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { useChartTheme } from '../../../hooks/use-chart-theme'
import { formatMoney } from '../../../lib/money'
import type { SimulationResult } from '../logic'

/**
 * Corpus growth by year (AC15.2). The dashboard's chart contract applies:
 * Recharts measures the DOM, so the SVG lives inside the ClientOnly
 * boundary (ADR-0011); the visually hidden data table stays OUTSIDE it so
 * screen readers get the exact numbers without JavaScript; colours resolve
 * from the daisyUI theme through useChartTheme so light and dark both read.
 * The simulator is rupee-denominated (parseAmount is INR-shaped), so every
 * amount formats as INR.
 */

interface ChartRow {
  label: string
  invested: number
  nominal: number
  real: number
}

function chartRows(result: SimulationResult): ChartRow[] {
  return result.years.map((row) => ({
    label: String(row.year),
    invested: row.investedMinor,
    nominal: row.nominalMinor,
    real: row.realMinor,
  }))
}

/** Axis ticks stay compact (₹23L); tooltips and the text table stay exact. */
function axisMoney(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  return compactMoney(Math.round(value), 'INR')
}

function exactMoney(value: unknown): string {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? formatMoney(value, 'INR')
    : ''
}

/** Theme-aware tooltip card with exact amounts (net-worth precedent). */
function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ name?: unknown; value?: unknown; color?: unknown }>
  label?: unknown
}) {
  if (!active || !payload || payload.length === 0) return null
  return (
    <div className="rounded-field border border-base-300 bg-base-100 px-3 py-2 text-xs shadow-md">
      <p className="font-medium">Year {String(label ?? '')}</p>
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
              {exactMoney(entry.value)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * The chart's text equivalent, rendered OUTSIDE the ClientOnly boundary so
 * it exists without JavaScript (the sr-only DIV does the clipping — a bare
 * table would stretch the page at phone widths).
 */
function HiddenTable({ rows }: { rows: ChartRow[] }) {
  const head = [
    'Year',
    'Invested to date',
    'Nominal corpus',
    'Real corpus (today’s rupees)',
    'Growth to date',
  ]
  return (
    <div className="sr-only">
      <table>
        <caption>
          Corpus growth by year. Exact amounts at each year end for the
          assumptions above.
        </caption>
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
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              <td>{formatMoney(row.invested, 'INR')}</td>
              <td>{formatMoney(row.nominal, 'INR')}</td>
              <td>{formatMoney(row.real, 'INR')}</td>
              <td>{formatMoney(row.nominal - row.invested, 'INR')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const AXIS_TICK = { fontSize: 11 } as const

export function SimulatorChartCard({ result }: { result: SimulationResult }) {
  const theme = useChartTheme()
  const rows = chartRows(result)
  return (
    <section
      aria-label="Corpus growth by year"
      className="rounded-box border border-base-300 p-4"
    >
      <h2 className="text-sm font-semibold">Corpus growth by year</h2>
      <HiddenTable rows={rows} />
      <div className="mt-3">
        <ClientOnly fallback={<LoadingSkeleton className="h-56 w-full" />}>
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
                tickFormatter={axisMoney}
              />
              <Tooltip content={(props) => <ChartTooltip {...props} />} />
              <Legend
                iconType="circle"
                iconSize={8}
                wrapperStyle={{ fontSize: 12 }}
              />
              <Area
                dataKey="invested"
                name="Invested"
                stroke={theme.success}
                fill={theme.success}
                fillOpacity={0.15}
                type="monotone"
              />
              <Line
                dataKey="nominal"
                name="Nominal corpus"
                stroke={theme.primary}
                strokeWidth={2}
                dot={false}
                type="monotone"
              />
              <Line
                dataKey="real"
                name="Real (today’s rupees)"
                stroke={theme.secondary}
                strokeWidth={2}
                strokeDasharray="4 4"
                dot={false}
                type="monotone"
              />
            </ComposedChart>
          </ResponsiveContainer>
        </ClientOnly>
      </div>
    </section>
  )
}
