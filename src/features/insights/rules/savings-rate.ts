/**
 * Savings-rate-drop rule (AC7.5): this month's savings rate
 * ((income − expenses) / income) at least 10 percentage points below the
 * trailing three-month average. Rates are compared in ROUNDED basis points
 * so the boundary is integer-exact: `0.5 − 0.4` in floats is
 * 0.09999999999999998, which would silently miss the exact 10-point
 * boundary. Needs the current month's income (no income → no rate) and at
 * least two trailing months with income so a single fluke month cannot set
 * the baseline. Currencies are evaluated independently (ADR-0005).
 */
import type { CurrencyTotal, InsightCard, InsightsReadModel } from '../schema'
import { transactionsLink } from './links'
import {
  BPS_PER_UNIT,
  RULE_IDS,
  SAVINGS_RATE_DROP_BPS,
  SAVINGS_RATE_MIN_TRAILING_MONTHS,
} from './thresholds'

/** Savings rate in basis points (5000 = 50%), or null without income. */
function rateBps(incomeMinor: number, expenseMinor: number): number | null {
  if (incomeMinor <= 0) return null
  return Math.round(((incomeMinor - expenseMinor) / incomeMinor) * BPS_PER_UNIT)
}

function totalFor(totals: CurrencyTotal[], currency: string): number {
  return totals.find((total) => total.currency === currency)?.amountMinor ?? 0
}

export function savingsRateDropRule(model: InsightsReadModel): InsightCard[] {
  const cards: InsightCard[] = []
  // The currency universe is the current month's totals; a currency that
  // only ever existed in trailing months cannot drop "this month".
  const currencies = new Set([
    ...model.currentTotals.income.map((total) => total.currency),
    ...model.currentTotals.expenses.map((total) => total.currency),
  ])
  for (const currency of currencies) {
    const currentRate = rateBps(
      totalFor(model.currentTotals.income, currency),
      totalFor(model.currentTotals.expenses, currency),
    )
    if (currentRate === null) continue
    // Average of the trailing months that HAVE a rate.
    const trailingRates = model.trailingTotals
      .map((month) =>
        rateBps(totalFor(month.income, currency), totalFor(month.expenses, currency)),
      )
      .filter((rate): rate is number => rate !== null)
    if (trailingRates.length < SAVINGS_RATE_MIN_TRAILING_MONTHS) continue
    const baseline = Math.round(
      trailingRates.reduce((sum, rate) => sum + rate, 0) / trailingRates.length,
    )
    const drop = baseline - currentRate
    if (drop < SAVINGS_RATE_DROP_BPS) continue
    cards.push({
      id: `${RULE_IDS.savingsRate}:${currency}`,
      severity: 'warning',
      title: 'Your savings rate dropped',
      body: `You kept ${(currentRate / 100).toFixed(1)}% of your ${currency} income this month, down from ${(baseline / 100).toFixed(1)}% on average over the last ${trailingRates.length} months.`,
      reason: `The savings rate fell by at least ${(SAVINGS_RATE_DROP_BPS / 100).toFixed(0)} percentage points versus the trailing ${trailingRates.length}-month average (${(baseline / 100).toFixed(1)}% → ${(currentRate / 100).toFixed(1)}%).`,
      link: transactionsLink(model.month),
    })
  }
  // Deterministic order (currency code) — usually at most one card.
  cards.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return cards
}
