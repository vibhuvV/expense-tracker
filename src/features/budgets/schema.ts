/**
 * Budgets Zod contracts (task 6.1, AC8.1–AC8.6, ADR-0009/0010) —
 * client-safe: the boundary's single source of truth for data crossing
 * between the browser and server/functions.ts. Types come from `z.infer`
 * only.
 *
 * Money: the raw amount arrives as a STRING and is parsed once through
 * parseAmount() (ADR-0005) — the same wire shape as transactions, so the
 * FE amount field behaves identically everywhere. The month is `YYYY-MM`.
 */
import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'
import {
  AmountParseError,
  parseAmount,
  type AmountParseFailure,
} from '../../lib/money'

const monthInput = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Use the YYYY-MM month format.')

/** Field messages for every parseAmount rejection (same copy as AC3.6). */
const AMOUNT_MESSAGES: Record<AmountParseFailure, string> = {
  empty: 'Enter an amount.',
  sign: 'The amount must be positive.',
  format: 'Enter a number, like 1,250.50.',
  decimals: 'Use at most 2 decimals.',
  zero: 'Enter an amount greater than zero.',
  range: 'That amount is too large.',
}

/**
 * Raw string in → integer paise out. The refine carries the specific
 * AmountParseError reason as the field message; the transform runs only
 * after the check passes, so parseAmount can never throw through Zod.
 */
const amountInput = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    try {
      parseAmount(value)
    } catch (error) {
      const reason = error instanceof AmountParseError ? error.reason : 'format'
      ctx.addIssue({ code: 'custom', message: AMOUNT_MESSAGES[reason] })
    }
  })
  .transform((value) => parseAmount(value))

/**
 * Budget status over the month (AC8.2, as amended by FIN-02) — see
 * status.ts for the thresholds. `at_limit` is exactly 100 % used: paid to
 * the limit, not an overrun.
 */
export const budgetStatusSchema = z.enum(['ok', 'warning', 'at_limit', 'over'])
export type BudgetStatus = z.infer<typeof budgetStatusSchema>

/** One budget row as written (the setBudget/removeBudget return). */
export const budgetDto = z.object({
  id: z.string(),
  categoryId: z.string(),
  /** Integer paise (ADR-0005) — a safe integer on the wire. */
  amountMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  currency: z.string().length(3),
  effectiveFrom: z
    .string()
    .refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type BudgetDto = z.infer<typeof budgetDto>

/** One budgeted category's month view (progress + status, AC8.2). */
export const budgetProgressDto = z.object({
  /** The effective budget row's id. */
  id: z.string(),
  categoryId: z.string(),
  categoryName: z.string(),
  categoryColor: z.string(),
  categoryIcon: z.string(),
  currency: z.string().length(3),
  budgetMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  /** Spent in the BUDGET's currency only — never summed across currencies. */
  spentMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  /** budget − spent, signed (negative = over). */
  remainingMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  status: budgetStatusSchema,
  /** Final text from the server (status.ts `budgetReason`): why this state. */
  reason: z.string(),
  /** The category's fixed/variable flag (AC2.7): a fixed commitment paid
   * exactly to its limit reads "Paid in full" (AC8.4). */
  categoryIsFixed: z.boolean(),
  effectiveFrom: z
    .string()
    .refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
})
export type BudgetProgress = z.infer<typeof budgetProgressDto>

/** AC8.5: an expense category with spend but no active budget this month. */
export const unbudgetedCategoryDto = z.object({
  categoryId: z.string(),
  categoryName: z.string(),
  categoryColor: z.string(),
  categoryIcon: z.string(),
  currency: z.string().length(3),
  spentMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
})
export type UnbudgetedCategory = z.infer<typeof unbudgetedCategoryDto>

/**
 * Budget coverage for one currency (AC8.5): how much of the month's
 * spending sits in budgeted categories. Pure arithmetic on the two lists
 * above, so it matches them by construction; archived categories are in
 * neither part (AC8.6). `coveredPercent` is budgeted ÷ (budgeted +
 * unbudgeted) as a display fraction — null when the share would mislead:
 * no positive spending, or a net-refund month for one of the parts.
 */
export const budgetCoverageDto = z.object({
  currency: z.string().length(3),
  budgetedMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  unbudgetedMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  coveredPercent: z.number().min(0).max(1).nullable(),
})
export type BudgetCoverage = z.infer<typeof budgetCoverageDto>

/** The month page payload (server fn listBudgetsForMonth). */
export const budgetMonthDto = z.object({
  month: monthInput,
  budgets: z.array(budgetProgressDto),
  unbudgeted: z.array(unbudgetedCategoryDto),
  coverage: z.array(budgetCoverageDto),
})
export type BudgetMonth = z.infer<typeof budgetMonthDto>

const categoryId = z.uuid()

/**
 * Set (create or change) the budget for one category, effective from
 * `month` (AC8.1/AC8.3). `month` defaults to the CURRENT month — the
 * service refuses months before it, so a change can never rewrite history.
 */
export const setBudgetInput = z.strictObject({
  categoryId,
  amount: amountInput,
  month: monthInput.optional(),
})
export type SetBudgetInput = z.infer<typeof setBudgetInput>

/** Remove (soft-archive) the whole budget of one category (AC8.1). */
export const removeBudgetInput = z.strictObject({ categoryId })
export type RemoveBudgetInput = z.infer<typeof removeBudgetInput>

/** List filters: the month is optional and defaults to today's. */
export const budgetMonthFilters = z.strictObject({
  month: monthInput.optional(),
})
export type BudgetMonthFilters = z.infer<typeof budgetMonthFilters>

/** The service/read seam takes a RESOLVED month (the server function
 * injects the default); this is its input shape. */
export const budgetMonthQuery = z.strictObject({ month: monthInput })
export type BudgetMonthQuery = z.infer<typeof budgetMonthQuery>
