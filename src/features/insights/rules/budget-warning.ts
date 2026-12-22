/**
 * Budget insight rule (AC8.4, Phase 6 — the card Phase 5's interface
 * anticipated, amended by FIN-02): a budgeted category whose month spend
 * reached 80 % of its budget fires a WARNING card, and a spend ABOVE the
 * budget a CRITICAL card — the 80 % boundary included. A budget used to
 * EXACTLY 100 % is at its limit, not over it: an INFO card for a
 * discretionary category, and no card at all for a fixed commitment
 * (`categoryIsFixed`, FIN-02 D3) that was simply paid in full. The
 * integer-exact status comes from the budgets feature's shared
 * implementation (features/budgets/status.ts); per-currency pairs only —
 * nothing is ever compared across currencies (ADR-0005). Pure: plain read
 * model in, cards out, no SQL, no framework.
 *
 * BUD-01: thresholds keep running off `status` (already computed against the
 * ALLOWANCE, D7 — never recomputed here); only the sentence's subject
 * follows the period — a rollover month names its carried-in part, an
 * annual budget frames spend as year to date, and the monthly wording is
 * byte-identical to the pre-BUD-01 text.
 */
import { budgetStatus } from '../../budgets/status'
import { formatMoney, sumMinor } from '../../../lib/money'
import type { InsightCard, InsightSeverity, InsightsReadModel } from '../schema'
import { budgetsLink } from './links'
import { RULE_IDS } from './thresholds'

/** Card order by urgency: what needs action first, the note last. */
const CARD_RANK: Record<InsightSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
}

export function budgetWarningRule(model: InsightsReadModel): InsightCard[] {
  const cards: Array<InsightCard & { rank: number; sortKey: number }> = []
  for (const budget of model.budgets) {
    const status = budgetStatus(budget.spentMinor, budget.budgetMinor)
    // A fixed commitment paid exactly to its limit is the plan working —
    // not something to raise.
    if (status === 'ok' || (status === 'at_limit' && budget.categoryIsFixed)) {
      continue
    }
    const spent = formatMoney(budget.spentMinor, budget.currency)
    const limit = formatMoney(budget.budgetMinor, budget.currency)
    // What the spend is measured against, in words (BUD-01 plan §Readers):
    // the allowance with its carried-in part for a rollover month, year-to-
    // date framing for an annual one; monthly stays exactly as before. A
    // zero carry-in reads as a plain allowance — the dashboard strip
    // suppresses its line the same way, so the two readers word it alike.
    const carriedIn =
      budget.periodKind === 'rollover' && budget.carryInMinor > 0
        ? ` (${formatMoney(budget.carryInMinor, budget.currency)} carried in)`
        : ''
    const subject =
      budget.periodKind === 'rollover'
        ? `${budget.categoryName} budget allowance${carriedIn}`
        : budget.periodKind === 'annual'
          ? `${budget.categoryName} annual budget, year to date`
          : `${budget.categoryName} budget`
    const severity: InsightSeverity =
      status === 'over'
        ? 'critical'
        : status === 'at_limit'
          ? 'info'
          : 'warning'
    cards.push({
      id: `${RULE_IDS.budget}:${budget.categoryId}:${budget.currency}`,
      // Currency is part of the id (matching the other rules): one category
      // can breach budgets in two currencies in the same month.
      severity,
      title:
        status === 'over'
          ? `${budget.categoryName} budget exceeded`
          : status === 'at_limit'
            ? `${budget.categoryName} budget fully used`
            : `${budget.categoryName} budget reached 80%`,
      body:
        status === 'over'
          ? `You've spent ${spent} of your ${limit} ${subject} — ${formatMoney(sumMinor(budget.spentMinor, -budget.budgetMinor), budget.currency)} over.`
          : status === 'at_limit'
            ? `You've spent ${spent} of your ${limit} ${subject} — exactly at the limit, not over it. Anything more is an overrun.`
            : `You've spent ${spent} of your ${limit} ${subject} — ${formatMoney(sumMinor(budget.budgetMinor, -budget.spentMinor), budget.currency)} left${budget.periodKind === 'monthly' ? ' this month' : ''}.`,
      reason:
        'This card appears when a category spends 80% or more of its budget: a warning from 80%, an informational note at exactly 100% (used to the limit, not over) and a critical card above 100%.',
      link: budgetsLink(model.month),
      rank: CARD_RANK[severity],
      sortKey: budget.spentMinor,
    })
  }
  // Most urgent first: overruns, then warnings, then the informational
  // at-limit note; within a severity, the highest spend. Severity leads
  // rather than raw spend, so a large warning is never pushed below a small
  // budget's at-limit note (raw spend depends on budget size, urgency does
  // not).
  cards.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.sortKey - a.sortKey ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  return cards.map(({ rank, sortKey, ...card }) => card)
}
