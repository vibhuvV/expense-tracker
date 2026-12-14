/**
 * Fastest-growing-categories rule (AC7.5): least-squares slope of the
 * category's expense totals over the last 3 months (x = 0, 1, 2). For three
 * evenly spaced points the slope algebra collapses to
 * slope × 2 = last − first, so the ₹500/month threshold is the pure integer
 * check `last − first ≥ 2 × 50_000` — no float boundary drift. Gates: a
 * non-zero first month (growth needs a baseline) and a ₹1,500 window total.
 * One card lists up to three categories, steepest first (thresholds.ts).
 */
import type { InsightCard, InsightsReadModel } from '../schema'
import { transactionsLink } from './links'
import {
  RULE_IDS,
  SLOPE_MIN_GROWTH_MINOR_PER_MONTH,
  SLOPE_MIN_TOTAL_MINOR,
  SLOPE_TOP_CATEGORIES,
  SLOPE_WINDOW_MONTHS,
} from './thresholds'
import { shiftMonth } from '../../../lib/dates'
import { formatMoney, sumMinor } from '../../../lib/money'

interface CategorySlope {
  categoryId: string
  categoryName: string
  currency: string
  /** slope × 2 in paise/month — stays a safe integer (2 × max ≤ 2^53−1). */
  doubledSlope: number
}

export function fastestGrowingRule(model: InsightsReadModel): InsightCard[] {
  // The window months, ascending: [m−2, m−1, m].
  const labels: string[] = []
  for (let back = SLOPE_WINDOW_MONTHS - 1; back >= 0; back--) {
    labels.push(shiftMonth(model.month, -back))
  }

  // One series per (category, currency): a total per window month, 0 when
  // the category had no spend that month.
  const series = new Map<
    string,
    { categoryId: string; categoryName: string; currency: string; amounts: number[] }
  >()
  for (const row of model.categoryMonths) {
    const monthIndex = labels.indexOf(row.month)
    if (monthIndex === -1) continue
    const key = `${row.categoryId}|${row.currency}`
    const entry =
      series.get(key) ??
      {
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        currency: row.currency,
        amounts: [0, 0, 0],
      }
    entry.amounts[monthIndex] = row.amountMinor
    series.set(key, entry)
  }

  const slopes: CategorySlope[] = []
  for (const { categoryId, categoryName, currency, amounts } of series.values()) {
    const first = amounts[0] ?? 0
    const last = amounts[SLOPE_WINDOW_MONTHS - 1] ?? 0
    const doubledSlope = last - first
    if (doubledSlope < SLOPE_MIN_GROWTH_MINOR_PER_MONTH * 2) continue
    if (first <= 0) continue
    if (sumMinor(...amounts) < SLOPE_MIN_TOTAL_MINOR) continue
    slopes.push({ categoryId, categoryName, currency, doubledSlope })
  }

  if (slopes.length === 0) return []
  slopes.sort((a, b) =>
    a.doubledSlope !== b.doubledSlope
      ? b.doubledSlope - a.doubledSlope
      : a.categoryId < b.categoryId ? -1 : a.categoryId > b.categoryId ? 1 : 0,
  )
  const top = slopes.slice(0, SLOPE_TOP_CATEGORIES)
  const listed = top
    .map(
      (slope) =>
        `${slope.categoryName} (+${formatMoney(Math.round(slope.doubledSlope / 2), slope.currency)}/mo)`,
    )
    .join(', ')
  return [
    {
      id: RULE_IDS.fastestGrowing,
      severity: 'info',
      title: 'Fastest-growing categories',
      body: `Over the last ${SLOPE_WINDOW_MONTHS} months these categories grew the fastest: ${listed}.`,
      reason: `Each category's spending was fitted with a straight line over the last ${SLOPE_WINDOW_MONTHS} months; only categories growing by at least ₹${SLOPE_MIN_GROWTH_MINOR_PER_MONTH / 100}/month with at least ₹${SLOPE_MIN_TOTAL_MINOR / 100} spent in total are listed.`,
      link: transactionsLink(model.month, top[0]?.categoryId),
    },
  ]
}
