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

import { budgetPeriodKindSchema } from './contracts'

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

/** The safe-integer paise guard every amount field on the wire carries. */
const safeAmountMinor = z
  .number()
  .int()
  .refine(Number.isSafeInteger, 'Amount is not a safe integer.')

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
 * The same pipeline, but a plain `0` is ACCEPTED (as 0 paise): an opening
 * carry-in may legitimately be zero, unlike a budget amount. Every other
 * parseAmount rejection keeps its usual field message.
 */
const amountInputAllowingZero = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    try {
      parseAmount(value)
    } catch (error) {
      if (error instanceof AmountParseError && error.reason === 'zero') return
      const reason = error instanceof AmountParseError ? error.reason : 'format'
      ctx.addIssue({ code: 'custom', message: AMOUNT_MESSAGES[reason] })
    }
  })
  .transform((value) => {
    try {
      return parseAmount(value)
    } catch (error) {
      // superRefine already rejected every non-zero failure, so this catch
      // can only be the zero case.
      if (error instanceof AmountParseError && error.reason === 'zero') {
        return 0
      }
      throw error
    }
  })

/**
 * The carry ceiling: `null` CLEARS the cap, an amount string sets it. The
 * amount must be strictly positive (unlike the opening carry, a zero cap is
 * meaningless) — parsed through the same pipeline so every rejection keeps
 * its usual field message.
 */
const carryCapInput = z
  .union([z.string().trim(), z.null()])
  .superRefine((value, ctx) => {
    if (value === null) return
    try {
      parseAmount(value)
    } catch (error) {
      const reason = error instanceof AmountParseError ? error.reason : 'format'
      ctx.addIssue({ code: 'custom', message: AMOUNT_MESSAGES[reason] })
    }
  })
  .transform((value) => (value === null ? null : parseAmount(value)))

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

/**
 * One budgeted category's month view (progress + status, AC8.2). The BUD-01
 * period fields (D7) carry the allowance's parts: `budgetMinor` IS the
 * allowance the status was computed against (monthly → base; rollover →
 * carry-in + base; annual → the limit) and `spentMinor` is the month's spend
 * (year to date for annual), so a reader that ignores the new fields still
 * compares spend with the right number. For a monthly budget every new field
 * is a constant.
 *
 * Every field is always on the wire: assemble.ts writes them for every
 * budget (the monthly constants for rows without a period fold), so readers
 * can rely on them outright.
 */
export const budgetProgressDto = z.object({
  /** The effective budget row's id. */
  id: z.string(),
  categoryId: z.string(),
  categoryName: z.string(),
  categoryColor: z.string(),
  categoryIcon: z.string(),
  currency: z.string().length(3),
  budgetMinor: safeAmountMinor,
  /** Spent in the BUDGET's currency only — never summed across currencies. */
  spentMinor: safeAmountMinor,
  /** budget − spent, signed (negative = over). */
  remainingMinor: safeAmountMinor,
  status: budgetStatusSchema,
  /** Final text from the server (status.ts `budgetReason`): why this state. */
  reason: z.string(),
  /** The category's fixed/variable flag (AC2.7): a fixed commitment paid
   * exactly to its limit reads "Paid in full" (AC8.4). */
  categoryIsFixed: z.boolean(),
  effectiveFrom: z
    .string()
    .refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  /** BUD-01 period fields (plan §Contracts, D7) — always on the wire. */
  periodKind: budgetPeriodKindSchema,
  /** The configured limit of the row governing the month. */
  baseMinor: safeAmountMinor,
  /** Unused allowance brought in: 0 for monthly and annual. */
  carryInMinor: safeAmountMinor,
  /** What flows to the next month; null when the period carries nothing. */
  carriesOutMinor: safeAmountMinor.nullable(),
  /** Annual only: 1–12, the viewed month's number in its year. */
  annualMonthsElapsed: safeAmountMinor
    .nullable()
    .refine(
      (value) => value === null || (value >= 1 && value <= 12),
      'Months elapsed must be between 1 and 12.',
    ),
  /** Annual only: limit ÷ 12, rounded to the paisa. */
  monthlyFundingMinor: safeAmountMinor.nullable(),
  /** The governing row's stored opening carry (0 except on a run's first
   * month) — so the edit dialog can show what it would keep or change. */
  openingCarryMinor: safeAmountMinor,
  /** The governing row's stored cap, null when uncapped — the edit dialog
   * prefills it and an emptied field sends `carryCap: null` to clear it. */
  carryCapMinor: safeAmountMinor.nullable(),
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

/** Target for the history/Trash functions (task 8.5): one budget ROW id.
 * Moved here from server/validation.ts (BUD-01, task 4.4) — its header
 * asked for exactly that once schema.ts was next edited. */
export const budgetIdInput = z.strictObject({ id: z.uuid() })
export type BudgetIdInput = z.infer<typeof budgetIdInput>

/**
 * Set (create or change) the budget for one category, effective from
 * `month` (AC8.1/AC8.3). `month` defaults to the CURRENT month — the
 * service refuses months before it, so a change can never rewrite history.
 * When the request SWITCHES the period kind (BUD-01 decision D5), the
 * default becomes the NEXT month: a mid-month switch has ambiguous carry.
 *
 * Period fields (BUD-01, plan §Contracts): omitted fields are inherited
 * from the row that would otherwise govern the target month (a brand-new
 * row gets monthly defaults and never copies an opening carry). `carryCap`
 * takes an amount string to SET the cap or an explicit null to CLEAR it.
 */
export const setBudgetInput = z.strictObject({
  categoryId,
  amount: amountInput,
  month: monthInput.optional(),
  periodKind: budgetPeriodKindSchema.optional(),
  /** Opening carry-in of a rollover run's FIRST month — may be 0. */
  openingCarry: amountInputAllowingZero.optional(),
  /** The carry ceiling: an amount string to set it, null to clear it. */
  carryCap: carryCapInput.optional(),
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
