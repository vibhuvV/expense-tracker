/**
 * Budget status thresholds (task 6.1, AC8.2) — the ONE integer-exact
 * implementation shared by the budgets page (`listForMonth`) and the
 * dashboard's budget-warning insight rule (AC7.5 completion). Pure — no
 * SQL, no framework — so the boundary behaviour is unit-testable directly.
 *
 * States (AC8.2 / Phase 6 AC): OK below 80 %, WARNING at exactly 80 % or
 * more, OVER at exactly 100 % or more:
 *   spent <  80 % → 'ok'
 *   spent ≥  80 % → 'warning'      (80 % exactly IS a warning)
 *   spent ≥ 100 % → 'over'         (100 % exactly IS over)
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
export function budgetStatus(spentMinor: number, budgetMinor: number): BudgetStatus {
  if (spentMinor >= budgetMinor) return 'over' // ≥ 100 % (100 % exactly IS over)
  if (spentMinor >= budgetWarningFloor(budgetMinor)) return 'warning' // ≥ 80 %
  return 'ok'
}
