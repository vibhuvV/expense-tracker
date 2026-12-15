/**
 * Net-worth view assembly (task 7.1, AC10.3/AC10.4, Architecture §8) — the
 * pure half of the read models. The repository aggregates in SQL per
 * (currency, type); these functions only PIVOT those already-summed rows
 * into the per-currency DTOs the page and chart render, through sumMinor's
 * safe-integer guards (ADR-0005: never floats, never summed across
 * currencies, overflow throws instead of rounding).
 *
 * Sign discipline (canonical, AC10.3): every snapshot balance is stored
 * SIGNED exactly as entered. `liabilitiesMinor` is the sum of liability-kind
 * balances AS ENTERED, and `netMinor = assetsMinor − liabilitiesMinor`:
 * a liability entered POSITIVE (a ₹5,00,000 loan stored as +50_000_000) is
 * money owed, so it SUBTRACTS from net; a liability entered NEGATIVE (a card
 * in credit or an overpaid loan, stored as −10_000) subtracts a negative,
 * i.e. adds back. Both signs stay meaningful — only the net arithmetic is
 * fixed here. No absolute value is applied anywhere in this feature.
 */
import { sumMinor } from '../../lib/money'
import type { AccountType, CurrencyTotals, SeriesPoint } from './schema'

/** One SQL aggregate row: the per-(currency, type) signed sum for a month. */
export interface TypeTotalRow {
  currency: string
  type: AccountType
  total: number
}

/** One SQL aggregate row for a series month (month is `YYYY-MM`). */
export interface SeriesRow {
  month: string
  currency: string
  type: AccountType
  total: number
}

/**
 * Pivots (currency, type, total) rows into one CurrencyTotals per currency,
 * with net = assets − liabilities (liabilities summed as entered). Currencies
 * are NEVER mixed: each currency's assets/liabilities/net come only from its
 * own rows. Deterministic: output is sorted by currency code ascending.
 */
export function assembleCurrencyTotals(rows: TypeTotalRow[]): CurrencyTotals[] {
  const byCurrency = new Map<string, { assets: number; liabilities: number }>()
  for (const row of rows) {
    const cell = byCurrency.get(row.currency) ?? { assets: 0, liabilities: 0 }
    if (row.type === 'asset') {
      cell.assets = sumMinor(cell.assets, row.total)
    } else {
      cell.liabilities = sumMinor(cell.liabilities, row.total)
    }
    byCurrency.set(row.currency, cell)
  }
  return [...byCurrency.entries()]
    .map(([currency, cell]) => ({
      currency,
      assetsMinor: cell.assets,
      liabilitiesMinor: cell.liabilities,
      // AC10.3: net = assets − liabilities, liabilities as entered (signed).
      // Negating a safe integer is exact; sumMinor guards the subtraction.
      netMinor: sumMinor(cell.assets, -cell.liabilities),
    }))
    .sort((a, b) =>
      a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0,
    )
}

/**
 * Pivots the series aggregate rows into monthly points, ordered by month
 * ascending. Months with NO snapshot on or before their month end produce
 * no SQL rows and therefore NO point (AC10.4: an account counts from its
 * first snapshot — and as-of values are monotone, so once any account has
 * a snapshot the later months all have one too; the axis simply starts at
 * the first month with data).
 */
export function assembleSeriesPoints(rows: SeriesRow[]): SeriesPoint[] {
  const byMonth = new Map<string, TypeTotalRow[]>()
  for (const row of rows) {
    const list = byMonth.get(row.month) ?? []
    list.push({ currency: row.currency, type: row.type, total: row.total })
    byMonth.set(row.month, list)
  }
  return [...byMonth.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([month, monthRows]) => ({
      month,
      totals: assembleCurrencyTotals(monthRows),
    }))
}
