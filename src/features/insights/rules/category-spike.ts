/**
 * Category-spike rule (AC7.5): an expense category that jumped ≥ 20% AND
 * ≥ ₹500 vs last month. Both legs are integer checks (thresholds.ts) so the
 * exact boundary (250_000 → 300_000 = +20%, +₹500) fires and one paise
 * below does not. A category with no last-month spend has no baseline and
 * is skipped — "new category" is not a spike against nothing. Currencies
 * are compared only with themselves (ADR-0005).
 */
import type { InsightCard, InsightsReadModel } from '../schema'
import { transactionsLink } from './links'
import {
  RULE_IDS,
  SPIKE_MIN_INCREASE_MINOR,
  SPIKE_RATIO_NUMERATOR,
} from './thresholds'
import { formatMoney } from '../../../lib/money'

export function categorySpikeRule(model: InsightsReadModel): InsightCard[] {
  const previous = new Map(
    model.categoryMonths
      .filter((row) => row.month === model.previousMonth)
      .map((row) => [`${row.categoryId}|${row.currency}`, row]),
  )
  const cards: Array<InsightCard & { increase: number }> = []
  for (const row of model.categoryMonths) {
    if (row.month !== model.month) continue
    const baseline = previous.get(`${row.categoryId}|${row.currency}`)
    if (!baseline || baseline.amountMinor <= 0) continue
    const increase = row.amountMinor - baseline.amountMinor
    if (increase < SPIKE_MIN_INCREASE_MINOR) continue
    // ≥ 20% ⇔ increase × 5 ≥ baseline. ×5 can only exceed 2^53 when the
    // increase alone is ≥ 1.8e15 paise — at which point ANY allowed
    // baseline (≤ 9e15) is ≤ 5 × increase, so the leg passes by inspection.
    const ratioLeg =
      increase > Number.MAX_SAFE_INTEGER / SPIKE_RATIO_NUMERATOR ||
      increase * SPIKE_RATIO_NUMERATOR >= baseline.amountMinor
    if (!ratioLeg) continue
    cards.push({
      // Currency is part of the id (matching savings-rate): one category can
      // spike in two currencies in the same month, and ids must stay unique.
      id: `${RULE_IDS.spike}:${row.categoryId}:${row.currency}`,
      severity: 'warning',
      title: `${row.categoryName} spending spiked`,
      body: `You spent ${formatMoney(row.amountMinor, row.currency)} on ${row.categoryName} this month, up ${formatMoney(increase, row.currency)} from last month.`,
      reason: `This category grew by at least 20% and at least ₹500 compared to last month (${formatMoney(baseline.amountMinor, row.currency)} → ${formatMoney(row.amountMinor, row.currency)}).`,
      link: transactionsLink(model.month, row.categoryId),
      increase,
    })
  }
  // Largest increase first — the card list leads with the worst offender.
  cards.sort((a, b) =>
    a.increase !== b.increase
      ? b.increase - a.increase
      : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )
  return cards.map(({ increase, ...card }) => card)
}
