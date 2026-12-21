/**
 * Health-score Zod contracts (task 8.4, AC16.1–AC16.3, Architecture §8) —
 * client-safe: the boundary's single source of truth for the financial
 * health score. Types come from `z.infer` only.
 *
 * Two contracts live here:
 * - `HealthScoreInput` — what the SQL assembler (server/queries.ts) supplies
 *   to the pure scorer (score.ts): per-month INR income/expense totals for
 *   the six complete months before the score month, the score month's
 *   budget statuses, its fixed-expense total, the active recurring EXPENSE
 *   rules and the INR net-worth series. INR only (ADR-0005 stance shared
 *   with BACKLOG #36/#42): every other currency is ignored by the
 *   assembler, never summed across.
 * - `HealthScoreDto` — what the server function returns: the 0–100 total
 *   and the five published components, each carrying its points, a status,
 *   a `neutral` flag with a final human-readable `reason` (AC16.2) and
 *   display-ready `inputs` (AC16.1). The UI renders reason + inputs
 *   straight from this DTO — they are final strings, not templates.
 *
 * Money per ADR-0005: integer paise, safe integers, never floats, never
 * summed across currencies. Months are `YYYY-MM` strings (ADR-0006).
 * The formula itself and every threshold constant live in score.ts
 * (AC16.3 — one documented, unit-tested file); the schema only fixes
 * shapes, and tests/unit/health-score.test.ts pins schema and constants
 * in sync.
 */
import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'
import { budgetStatusSchema } from '../budgets/schema'

const monthInput = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Use the YYYY-MM month format.')

/** Integer paise (ADR-0005): a safe integer, signed where noted. */
const safeAmount = z
  .number()
  .int()
  .refine(Number.isSafeInteger, 'Amount is not a safe integer.')

/* --------------------------------------------------------------------- *
 * Input — the assembler → pure-scorer contract
 * --------------------------------------------------------------------- */

/** The server function's only "input": today, computed SERVER-side in the
 * user's zone (ADR-0006) and passed down with the request instant for the
 * net-worth series' as-of clamping. The client sends nothing. */
const isoDate = z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.')
export const healthScoreQueryDto = z.strictObject({
  today: isoDate,
  now: z.date(),
})
export type HealthScoreQuery = z.infer<typeof healthScoreQueryDto>

/**
 * One month of the scoring window: INR income/expense totals for the six
 * COMPLETE months before the score month, ascending, no gaps — a month
 * with no transactions arrives as zeros (it counts as missing data in the
 * scorer's activity gate, not as a zero-savings month).
 */
export const healthMonthTotalsDto = z.object({
  month: monthInput,
  incomeMinor: safeAmount,
  expenseMinor: safeAmount,
  /** Purchases and refunds can cancel to zero without an empty month. */
  hasExpenses: z.boolean().optional(),
})
export type HealthMonthTotals = z.infer<typeof healthMonthTotalsDto>

/** One budgeted category's status for the score month: the budgets
 * feature's AC8.2 statuses, reused verbatim (ok | warning | at_limit |
 * over) so the score can never drift from the budgets page. */
export const healthBudgetStatusDto = z.object({
  categoryId: z.string(),
  categoryName: z.string(),
  status: budgetStatusSchema,
})
export type HealthBudgetStatus = z.infer<typeof healthBudgetStatusDto>

/**
 * One active recurring EXPENSE rule the load component counts. The
 * assembler filters to status='active', kind='expense', INR and unexpired
 * (endDate null or ≥ today) — anything else never reaches the scorer.
 */
export const healthRuleDto = z.object({
  id: z.string(),
  title: z.string(),
  amountMinor: safeAmount,
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']),
})
export type HealthRule = z.infer<typeof healthRuleDto>

/**
 * One net-worth series point: the INR NET total (assets + signed liabilities,
 * liabilities as entered) as of that month's end, clamped at today. Months
 * with no INR snapshot contribute no point (the net-worth series' own rule).
 */
export const healthNetWorthPointDto = z.object({
  month: monthInput,
  netMinor: safeAmount,
})
export type HealthNetWorthPoint = z.infer<typeof healthNetWorthPointDto>

/**
 * Everything the pure scorer sees. `months` is ALWAYS exactly six entries
 * (the six complete months before `month`) — the window size the scorer
 * documents as HEALTH_SCORE.windowMonths, pinned equal by a unit test.
 */
export const healthScoreInputDto = z.strictObject({
  /** The score month (the user's current month, YYYY-MM). */
  month: monthInput,
  months: z.array(healthMonthTotalsDto).length(6),
  /** The score month's fixed expenses, INR paise (recurring-generated or
   * is_fixed categories — the insights fixed-vs-variable definition). */
  fixedCostMinor: safeAmount,
  budgets: z.array(healthBudgetStatusDto),
  rules: z.array(healthRuleDto),
  /** INR net-worth series points, ascending, months with data only. */
  netWorth: z.array(healthNetWorthPointDto),
})
export type HealthScoreInput = z.infer<typeof healthScoreInputDto>

/* --------------------------------------------------------------------- *
 * Output — the server function → UI contract
 * --------------------------------------------------------------------- */

/** Component identifiers, in the published (Architecture §8) order. */
export const healthComponentIdSchema = z.enum([
  'savings-rate',
  'budget-discipline',
  'fixed-cost-burden',
  'subscription-load',
  'net-worth-momentum',
])
export type HealthComponentId = z.infer<typeof healthComponentIdSchema>

/** One display-ready input row: a final label and a final formatted value
 * (₹ strings, percentages, counts) the UI prints as-is (AC16.1). */
export const healthInputRowDto = z.object({
  label: z.string(),
  value: z.string(),
})
export type HealthInputRow = z.infer<typeof healthInputRowDto>

/**
 * One scored component. `status` is 'neutral' exactly when `neutral` is
 * true (missing data — points are half the maximum); otherwise 'ok' when
 * points are at least half the maximum and 'low' below that. `points` is
 * an exact rational of the integer threshold legs (the UI rounds for
 * display); `reason` and `inputs` are final human-readable strings.
 */
export const healthComponentDto = z.object({
  id: healthComponentIdSchema,
  label: z.string(),
  maxPoints: z.number().int().positive(),
  points: z.number().min(0),
  status: z.enum(['ok', 'neutral', 'low']),
  neutral: z.boolean(),
  /** Final "how this was computed / what is missing" text (AC16.2). */
  reason: z.string(),
  inputs: z.array(healthInputRowDto),
})
export type HealthComponent = z.infer<typeof healthComponentDto>

/** The full health-score payload (server fn getHealthScore). */
export const healthScoreDto = z.object({
  month: monthInput,
  /** Sum of the five component points, 0–100. */
  total: z.number().min(0).max(100),
  /** Always the five components, in the published order. */
  components: z.array(healthComponentDto).length(5),
})
export type HealthScoreDto = z.infer<typeof healthScoreDto>
