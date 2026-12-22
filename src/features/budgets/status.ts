/**
 * Budget status thresholds (task 6.1, AC8.2) — the ONE integer-exact
 * implementation shared by the budgets page (`listForMonth`), the
 * dashboard's budget insight rule (AC8.4), the health score (AC16.4) and
 * the MCP summary. Pure — no SQL, no framework — so the boundary behaviour
 * is unit-testable directly.
 *
 * States (AC8.2, amended by FIN-02), decided on integer paise and never on
 * a rounded percentage:
 *   spent <  80 %       → 'ok'
 *   spent ≥  80 %       → 'warning'    (80 % exactly IS a warning)
 *   spent === budget    → 'at_limit'   (exactly 100 %: paid to the limit,
 *                                       NOT an overrun)
 *   spent >  budget     → 'over'       (above 100 %)
 *
 * The 80 % leg is `spent × 5 ≥ budget × 4`, evaluated WITHOUT floats and
 * WITHOUT overflowing 2^53: the warning threshold is computed as
 * `4 × floor(budget / 5) + budget % 5`, which is exactly ceil(4·budget/5)
 * — every intermediate value stays ≤ 4 × MAX_AMOUNT_MINOR / 5 ≈ 7.2e15.
 * Comparing `spent ≥ ceil(4·budget/5)` is equivalent to the
 * cross-multiplied form for integer spent (spent·5 ≥ 4·budget ⇔
 * spent ≥ 4·budget/5 ⇔ spent ≥ ceil(4·budget/5)), so one paise below 80 %
 * stays 'ok' and the exact boundary fires. A float `spent / budget ≥ 0.8`
 * would be wrong at the boundary — 0.8 is not exactly representable.
 */
import { formatMoney, sumMinor } from '../../lib/money'
import type { BudgetPeriodKind } from './contracts'
import type { BudgetStatus } from './schema'

export const BUDGET_WARNING_NUMERATOR = 4 // 4/5 = 80 %
export const BUDGET_WARNING_DENOMINATOR = 5

/**
 * The smallest integer spend that is ≥ 80 % of `budget`, in integer paise.
 * Exact for every budget up to MAX_AMOUNT_MINOR (ADR-0005): floor and
 * remainder split the product so nothing exceeds the safe range.
 */
export function budgetWarningFloor(budgetMinor: number): number {
  const whole = Math.floor(budgetMinor / BUDGET_WARNING_DENOMINATOR)
  const remainder = budgetMinor % BUDGET_WARNING_DENOMINATOR
  return (
    whole * BUDGET_WARNING_NUMERATOR +
    // ceil(4·remainder/5) = remainder for remainder 0..4 (0, .8→1, 1.6→2,
    // 2.4→3, 3.2→4): the fractional remainder of the 4/5 product, rounded up.
    remainder
  )
}

/**
 * The month's status for one (spent, budget) pair, per currency — callers
 * never compare across currencies (ADR-0005).
 */
export function budgetStatus(
  spentMinor: number,
  budgetMinor: number,
): BudgetStatus {
  // A stored budget is always positive, so this guard is unreachable through
  // the API; it keeps the function total for a zero budget (AC8.2): no
  // spending is not an overrun, any spending is over.
  if (budgetMinor <= 0) return spentMinor > 0 ? 'over' : 'ok'
  if (spentMinor > budgetMinor) return 'over' // above 100 %
  if (spentMinor === budgetMinor) return 'at_limit' // exactly 100 %
  if (spentMinor >= budgetWarningFloor(budgetMinor)) return 'warning' // ≥ 80 %
  return 'ok'
}

/** The period context the reason's wording needs (BUD-01): the kind and,
 * for a rollover month, the carry folded into the allowance. Absent (or
 * `monthly`) means the plain monthly wording, unchanged. */
export interface BudgetReasonPeriod {
  periodKind: BudgetPeriodKind
  /** The carry-in included in the allowance (rollover months, else 0). */
  carryInMinor: number
}

/**
 * The plain-language reason for one budget's status (AC8.2): final text,
 * composed here on the server so every reader — the budgets page, MCP —
 * shows the same words instead of recomposing its own. A fixed commitment
 * (the category's `is_fixed` flag — FIN-02 D3) that lands exactly on its
 * limit was planned, so it reads "Paid in full" rather than "fully used".
 *
 * BUD-01: with a rollover/annual `period` the sentence composes the period
 * into the words — a rollover month names its carried-in amount and notes
 * that nothing carries forward once the allowance is gone; an annual month
 * frames spend as year to date. Without a period (or for `monthly`) the
 * wording is BYTE-IDENTICAL to the pre-BUD-01 text.
 */
export function budgetReason(
  spentMinor: number,
  budgetMinor: number,
  currency: string,
  categoryIsFixed: boolean,
  period?: BudgetReasonPeriod,
): string {
  const budget = formatMoney(budgetMinor, currency)
  switch (budgetStatus(spentMinor, budgetMinor)) {
    case 'ok':
      if (period?.periodKind === 'rollover') {
        return `${formatMoney(sumMinor(budgetMinor, -spentMinor), currency)} left of the ${budget} allowance (${formatMoney(period.carryInMinor, currency)} carried in).`
      }
      if (period?.periodKind === 'annual') {
        return `${formatMoney(sumMinor(budgetMinor, -spentMinor), currency)} left of the ${budget} annual budget (year to date).`
      }
      return `${formatMoney(sumMinor(budgetMinor, -spentMinor), currency)} left of ${budget}.`
    case 'warning':
      if (period?.periodKind === 'rollover') {
        return `${formatMoney(sumMinor(budgetMinor, -spentMinor), currency)} left of the ${budget} allowance (${formatMoney(period.carryInMinor, currency)} carried in) — 80 % or more used.`
      }
      if (period?.periodKind === 'annual') {
        return `${formatMoney(sumMinor(budgetMinor, -spentMinor), currency)} left of the ${budget} annual budget (year to date) — 80 % or more used.`
      }
      return `${formatMoney(sumMinor(budgetMinor, -spentMinor), currency)} left of ${budget} — 80 % or more used.`
    case 'at_limit':
      if (period?.periodKind === 'rollover') {
        return categoryIsFixed
          ? `Paid in full — exactly the ${budget} planned. Not an overrun. Nothing carries to next month.`
          : `Fully used — ${formatMoney(spentMinor, currency)} of the ${budget} allowance. Nothing carries to next month.`
      }
      if (period?.periodKind === 'annual') {
        return categoryIsFixed
          ? `Paid in full — exactly the ${budget} planned for the year. Not an overrun.`
          : `Fully used — ${formatMoney(spentMinor, currency)} of the ${budget} annual budget (year to date). Anything more is over.`
      }
      return categoryIsFixed
        ? `Paid in full — exactly the ${budget} planned. Not an overrun.`
        : `Fully used — ${formatMoney(spentMinor, currency)} of ${budget}. Anything more is over.`
    case 'over':
      if (period?.periodKind === 'rollover') {
        return `${formatMoney(sumMinor(spentMinor, -budgetMinor), currency)} over the ${budget} allowance — nothing carries to next month.`
      }
      if (period?.periodKind === 'annual') {
        return `${formatMoney(sumMinor(spentMinor, -budgetMinor), currency)} over the ${budget} annual budget (year to date).`
      }
      return `${formatMoney(sumMinor(spentMinor, -budgetMinor), currency)} over the ${budget} limit.`
  }
}
