/**
 * Unusually-large-transaction rule (AC7.5): an expense whose z-score
 * against its category's prior amounts ((amount − mean) / stddev, stats
 * pre-computed in SQL) is STRICTLY above 3, with at least 5 prior
 * transactions in that category. Strictly-above means z = 3 exactly does
 * NOT fire. stddev 0 (every prior identical) makes any larger amount
 * infinitely unusual — that fires; an equal amount does not. Only
 * statistics touch floats here; the amounts themselves stay integers
 * (ADR-0005).
 */
import type { InsightCard, InsightsReadModel } from '../schema'
import { transactionsLink } from './links'
import { RULE_IDS, Z_MIN_PRIOR_COUNT, Z_SCORE_THRESHOLD } from './thresholds'
import { formatMoney } from '../../../lib/money'

export function largeTransactionRule(model: InsightsReadModel): InsightCard[] {
  const stats = new Map(
    model.categoryStats.map((row) => [`${row.categoryId}|${row.currency}`, row]),
  )
  const cards: Array<InsightCard & { amountMinor: number }> = []
  for (const txn of model.monthExpenses) {
    const baseline = stats.get(`${txn.categoryId}|${txn.currency}`)
    if (!baseline || baseline.priorCount < Z_MIN_PRIOR_COUNT) continue
    const deviation = txn.amountMinor - baseline.meanMinor
    if (deviation <= 0) continue // at/below the category's norm is never "large"
    const zScore =
      baseline.stdDevMinor > 0
        ? deviation / baseline.stdDevMinor
        : Number.POSITIVE_INFINITY
    if (!(zScore > Z_SCORE_THRESHOLD)) continue
    cards.push({
      id: `${RULE_IDS.largeTransaction}:${txn.id}`,
      severity: 'info',
      title: 'Unusually large transaction',
      body: `A ${formatMoney(txn.amountMinor, txn.currency)} expense is far above this category's usual amount (typically around ${formatMoney(Math.round(baseline.meanMinor), txn.currency)}).`,
      reason: `The category's last ${baseline.priorCount} expenses average ${formatMoney(Math.round(baseline.meanMinor), txn.currency)} with a spread of ${formatMoney(Math.round(baseline.stdDevMinor), txn.currency)}; this one is more than ${Z_SCORE_THRESHOLD} standard deviations above that (z ≈ ${zScore === Number.POSITIVE_INFINITY ? '∞' : zScore.toFixed(1)}).`,
      link: transactionsLink(model.month, txn.categoryId),
      amountMinor: txn.amountMinor,
    })
  }
  // Largest amount first — deterministic, worst first.
  cards.sort((a, b) =>
    a.amountMinor !== b.amountMinor
      ? b.amountMinor - a.amountMinor
      : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )
  return cards.map(({ amountMinor, ...card }) => card)
}
