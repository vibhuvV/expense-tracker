/**
 * Budget warning rule (AC8.4, Phase 6 — the card Phase 5's interface
 * anticipated): a budgeted category whose month spend reached 80 % of its
 * budget fires a WARNING card, and 100 % or more a CRITICAL card — the
 * exact boundaries included (80 % exactly IS a warning, 100 % exactly IS
 * over). The integer-exact status comes from the budgets feature's shared
 * implementation (features/budgets/status.ts); per-currency pairs only —
 * nothing is ever compared across currencies (ADR-0005). Pure: plain read
 * model in, cards out, no SQL, no framework.
 */
import { budgetStatus } from '../../budgets/status'
import { formatMoney } from '../../../lib/money'
import type { InsightCard, InsightsReadModel } from '../schema'
import { budgetsLink } from './links'
import { RULE_IDS } from './thresholds'

export function budgetWarningRule(model: InsightsReadModel): InsightCard[] {
  const cards: Array<InsightCard & { sortKey: number }> = []
  for (const budget of model.budgets) {
    const status = budgetStatus(budget.spentMinor, budget.budgetMinor)
    if (status === 'ok') continue
    const over = status === 'over'
    const overspend = budget.spentMinor - budget.budgetMinor
    cards.push({
      id: `${RULE_IDS.budget}:${budget.categoryId}:${budget.currency}`,
      // Currency is part of the id (matching the other rules): one category
      // can breach budgets in two currencies in the same month.
      severity: over ? 'critical' : 'warning',
      title: over
        ? `${budget.categoryName} budget exceeded`
        : `${budget.categoryName} budget reached 80%`,
      body: over
        ? `You've spent ${formatMoney(budget.spentMinor, budget.currency)} of your ${formatMoney(budget.budgetMinor, budget.currency)} ${budget.categoryName} budget — ${formatMoney(overspend, budget.currency)} over.`
        : `You've spent ${formatMoney(budget.spentMinor, budget.currency)} of your ${formatMoney(budget.budgetMinor, budget.currency)} ${budget.categoryName} budget — ${formatMoney(budget.budgetMinor - budget.spentMinor, budget.currency)} left this month.`,
      reason:
        'This card appears when a category spends 80% or more of its monthly budget (warning) or reaches 100% (over).',
      link: budgetsLink(model.month),
      // Over budgets first, then the highest spend within a state.
      sortKey: (over ? Number.MAX_SAFE_INTEGER : budget.spentMinor),
    })
  }
  cards.sort((a, b) =>
    a.sortKey !== b.sortKey
      ? b.sortKey - a.sortKey
      : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )
  return cards.map(({ sortKey, ...card }) => card)
}
