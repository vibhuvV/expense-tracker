/**
 * Insight-rule constants (Architecture §8) — THE one file for every
 * threshold, cap and rule id. Rules import from here and nowhere else, so
 * tuning a rule never means hunting for magic numbers.
 *
 * Money thresholds are integer paise (ADR-0005); rate thresholds are basis
 * points (1 bp = 0.01 percentage point) so boundary comparisons stay
 * integer-exact — never a float `>=` against 0.1 or 0.2.
 */

/** Rule identifiers, embedded in card ids (`<rule>:<subject>`). */
export const RULE_IDS = {
  spike: 'category-spike',
  budget: 'budget-warning',
  largeTransaction: 'large-transaction',
  fastestGrowing: 'fastest-growing-categories',
  savingsRate: 'savings-rate-drop',
} as const

/**
 * Category spike (AC7.5): fires when a category's expense rose by at least
 * 20% AND at least ₹500 vs last month. The 20% leg is checked as
 * `increase × 5 ≥ previous` in integers — `increase / previous ≥ 0.2` in
 * floats misses the exact boundary (250_000 → 300_000 is exactly 20% but
 * `0.2` is not exactly representable).
 */
export const SPIKE_MIN_INCREASE_MINOR = 50_000 // ₹500
export const SPIKE_RATIO_NUMERATOR = 5 // increase × 5 ≥ previous ⇔ ≥ 20%

/**
 * Unusually large transaction (AC7.5): an expense whose z-score against its
 * category's prior amounts is STRICTLY above 3 (a 3σ boundary is "at the
 * edge", not beyond it), with at least 5 prior transactions so the baseline
 * exists. The lookback window for those priors (SQL side, same constant).
 */
export const Z_SCORE_THRESHOLD = 3
export const Z_MIN_PRIOR_COUNT = 5
export const Z_LOOKBACK_MONTHS = 6

/**
 * Fastest-growing categories (AC7.5): least-squares slope over the last 3
 * months. For three evenly spaced points the slope is (last − first) / 2,
 * so the ₹500/month threshold is the integer check `last − first ≥
 * 2 × 50_000` — no floats. Gates: the category must have spent something in
 * the first month of the window (growth needs a baseline) and at least
 * ₹1,500 across the window (a ₹12 category doubling is not an insight).
 */
export const SLOPE_WINDOW_MONTHS = 3
export const SLOPE_MIN_GROWTH_MINOR_PER_MONTH = 50_000 // ₹500/month
export const SLOPE_MIN_TOTAL_MINOR = 150_000 // ₹1,500 over the window
export const SLOPE_TOP_CATEGORIES = 3

/**
 * Budget cards (AC8.4, wired in Phase 6 task 6.1/6.2, amended by FIN-02): a
 * budgeted category at ≥ 80 % (warning) or above 100 % (critical/over) of
 * its budget; exactly 100 % is "at limit" — informational, never critical.
 * The integer-exact legs are OWNED by the budgets feature
 * (features/budgets/status.ts — the ONE implementation the budgets page and
 * this rule share) and re-exported here so Architecture §8's "thresholds in
 * one file" stays true for rule tuning; equality with the documented
 * values is contract-tested in tests/unit/insights/rules.test.ts.
 */
export {
  BUDGET_WARNING_NUMERATOR,
  BUDGET_WARNING_DENOMINATOR,
} from '../../budgets/status'

/**
 * Savings-rate drop (AC7.5): this month's savings rate at least 10
 * percentage points (1000 bps) below the trailing three-month average,
 * computed in rounded basis points. Needs at least two trailing months with
 * income so one fluke month cannot set the baseline.
 */
export const BPS_PER_UNIT = 10_000 // 100% in basis points
export const SAVINGS_RATE_DROP_BPS = 1_000 // 10 percentage points
export const SAVINGS_RATE_TRAILING_MONTHS = 3
export const SAVINGS_RATE_MIN_TRAILING_MONTHS = 2

/** Safety cap on the card list — rules can fire for many subjects at once. */
export const MAX_CARDS = 12
