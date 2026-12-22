/**
 * Insights Zod contracts (Architecture §8, ADR-0009 appendix, ADR-0010) —
 * client-safe: the boundary's single source of truth for everything the
 * dashboard and the insight cards consume. Types come from `z.infer` only.
 *
 * Money per ADR-0005: every amount is integer paise (`number`), and every
 * aggregate is grouped PER CURRENCY — nothing here ever sums across
 * currencies. Ratios (share percent, savings rate, deltas) may be floats;
 * they are rounded only for display by the UI.
 *
 * Dates per ADR-0006: months are `YYYY-MM` strings, days `YYYY-MM-DD`;
 * "today" is always injected SERVER-side in the user's zone — the client
 * sends at most an optional month.
 *
 * The read model for the pure rules (`insightsReadModelDto`) is also
 * declared here: it is the contract between the SQL layer and `rules/`,
 * carrying everything the rules need so they stay pure (no SQL, no
 * framework imports).
 */
import { z } from 'zod'

import { budgetPeriodKindSchema } from '../budgets/contracts'
import { isIsoDate } from '../../lib/dates'

const monthInput = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Use the YYYY-MM month format.')

const isoDate = z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.')

/** Integer paise (ADR-0005): a safe integer, positive for stored amounts. */
const safeAmount = z
  .number()
  .int()
  .refine(Number.isSafeInteger, 'Amount is not a safe integer.')

/* --------------------------------------------------------------------- *
 * Shared atoms
 * --------------------------------------------------------------------- */

/**
 * One per-currency total. Amounts are NEVER summed across currencies
 * (ADR-0005) — iteration 1 only ever has INR, but the shape is ready.
 */
export const currencyTotalDto = z.object({
  currency: z.string().length(3),
  amountMinor: safeAmount,
})
export type CurrencyTotal = z.infer<typeof currencyTotalDto>

/**
 * Month-over-month change for one currency: `amountMinor` is
 * current − previous (signed, may be negative); `percent` is the relative
 * change as a float, null when the previous month had no data (a ratio
 * against zero is meaningless).
 */
export const currencyDeltaDto = z.object({
  currency: z.string().length(3),
  amountMinor: safeAmount,
  percent: z.number().nullable(),
})
export type CurrencyDelta = z.infer<typeof currencyDeltaDto>

/** Income/expense/savings rate for one currency, as a fraction (0.25 = 25%). */
export const savingsRateDto = z.object({
  currency: z.string().length(3),
  /** (income − expenses) / income; null when the month had no income. */
  rate: z.number().nullable(),
})
export type SavingsRate = z.infer<typeof savingsRateDto>

/* --------------------------------------------------------------------- *
 * Dashboard month read model (task 5.1)
 * --------------------------------------------------------------------- */

/** AC7.2 KPIs — per currency, equal to the sums of the month's transactions. */
export const monthKpisDto = z.object({
  income: z.array(currencyTotalDto),
  expenses: z.array(currencyTotalDto),
  /** income − expenses per currency (signed; can be negative). */
  savings: z.array(currencyTotalDto),
  savingsRate: z.array(savingsRateDto),
})
export type MonthKpis = z.infer<typeof monthKpisDto>

/** Month-over-month deltas (AC7.3 trend), current vs previous month. */
export const monthDeltasDto = z.object({
  income: z.array(currencyDeltaDto),
  expenses: z.array(currencyDeltaDto),
})
export type MonthDeltas = z.infer<typeof monthDeltasDto>

/**
 * AC7.3 fixed vs variable split of the month's EXPENSES. Fixed = generated
 * by a recurring rule OR in a category with `is_fixed` (Architecture §8).
 * Income is not classified — fixed/variable is a spending concept.
 */
export const fixedVsVariableDto = z.object({
  fixed: z.array(currencyTotalDto),
  variable: z.array(currencyTotalDto),
})
export type FixedVsVariable = z.infer<typeof fixedVsVariableDto>

/** One month of the 12-month series (AC7.3). Empty arrays when no data. */
export const seriesMonthDto = z.object({
  month: monthInput,
  income: z.array(currencyTotalDto),
  expenses: z.array(currencyTotalDto),
})
export type SeriesMonth = z.infer<typeof seriesMonthDto>

/** One slice of "spending by category" (AC7.3): top 8 + Other. */
export const categorySliceDto = z.object({
  categoryId: z.string(),
  categoryName: z.string(),
  categoryColor: z.string(),
  categoryIcon: z.string(),
  currency: z.string().length(3),
  amountMinor: safeAmount,
  /** Share of that currency's month expense total, float (0.25 = 25%). */
  sharePercent: z.number(),
  transactionCount: z.number().int(),
})
export type CategorySlice = z.infer<typeof categorySliceDto>

/** Spending by category for one month: top 8 slices + the Other bucket. */
export const spendingByCategoryDto = z.object({
  slices: z.array(categorySliceDto),
  /** Everything beyond the top 8, per currency. */
  other: z.array(currencyTotalDto),
  /** The month's full expense total, per currency (slices + other). */
  totals: z.array(currencyTotalDto),
})
export type SpendingByCategory = z.infer<typeof spendingByCategoryDto>

/** The full dashboard payload for one month (server fn getDashboardMonth). */
export const dashboardMonthDto = z.object({
  month: monthInput,
  cashFlow: z.array(
    currencyTotalDto.extend({
      unknownExpenseCount: z.int().nonnegative(),
    }),
  ),
  kpis: monthKpisDto,
  investmentReporting: z.boolean().optional(),
  investments: z.array(currencyTotalDto),
  /**
   * AC7.2 (FIN-01): income after spending and investments — savings minus
   * contributions, per currency. Present exactly when `investmentReporting`
   * is true: before opt-in contributions sit inside consumption and
   * subtracting them again would double-count.
   */
  afterSpendingAndInvestments: z.array(currencyTotalDto).optional(),
  deltas: monthDeltasDto,
  fixedVsVariable: fixedVsVariableDto,
  /** 12 entries, ascending, ending at `month` (no gaps — chart axis). */
  series: z.object({ months: z.array(seriesMonthDto) }),
  categories: spendingByCategoryDto,
})
export type DashboardMonth = z.infer<typeof dashboardMonthDto>

/* --------------------------------------------------------------------- *
 * Insight cards (task 5.2, AC7.5)
 * --------------------------------------------------------------------- */

export const insightSeveritySchema = z.enum(['info', 'warning', 'critical'])
export type InsightSeverity = z.infer<typeof insightSeveritySchema>

/**
 * One insight card. `reason` is the "Why am I seeing this?" text; `link`
 * points at an app route that lets the user act on the card (e.g.
 * `/transactions?month=2026-07&categoryId=<id>&kind=expense`).
 */
export const insightCardDto = z.object({
  id: z.string(),
  severity: insightSeveritySchema,
  title: z.string(),
  body: z.string(),
  reason: z.string(),
  link: z.string(),
})
export type InsightCard = z.infer<typeof insightCardDto>

/** The month's cards (server fn getMonthInsights). */
export const monthInsightsDto = z.object({
  month: monthInput,
  cards: z.array(insightCardDto),
})
export type MonthInsights = z.infer<typeof monthInsightsDto>

/* --------------------------------------------------------------------- *
 * The rules' read model — pure input contract (no SQL reaches rules/)
 * --------------------------------------------------------------------- */

/** Per-category expense total for one month, one currency (display name
 * denormalised from the join so rules can write plain-language cards). */
export const ruleCategoryMonthDto = z.object({
  categoryId: z.string(),
  categoryName: z.string(),
  month: monthInput,
  currency: z.string().length(3),
  amountMinor: safeAmount,
})
export type RuleCategoryMonth = z.infer<typeof ruleCategoryMonthDto>

/**
 * Aggregate stats of a category's PRIOR expense amounts (the z-score rule's
 * baseline). mean/stdDev are float8 statistics — statistics, not money
 * totals; they never re-enter money arithmetic.
 */
export const ruleCategoryStatsDto = z.object({
  categoryId: z.string(),
  currency: z.string().length(3),
  /** Expense transactions in the lookback window (before the current month). */
  priorCount: z.number().int(),
  meanMinor: z.number(),
  /** Sample stddev; 0 when fewer than 2 priors or all priors are equal. */
  stdDevMinor: z.number(),
})
export type RuleCategoryStats = z.infer<typeof ruleCategoryStatsDto>

/** One expense transaction of the current month (z-score rule input). */
export const ruleExpenseDto = z.object({
  id: z.string(),
  categoryId: z.string(),
  currency: z.string().length(3),
  amountMinor: safeAmount,
})
export type RuleExpense = z.infer<typeof ruleExpenseDto>

/**
 * One budgeted category's month status (Phase 6, AC8.4 — the budget-rule's
 * input). Spent and budget are the SAME currency (never compared across
 * currencies, ADR-0005); the rule derives ok/warning/at_limit/over with
 * the budgets feature's integer-exact thresholds. `categoryIsFixed` is the
 * category's fixed/variable flag (AC2.7): a fixed commitment paid exactly
 * to its limit raises no card (FIN-02).
 *
 * BUD-01 (D7): `budgetMinor` is the ALLOWANCE the status was computed
 * against (monthly → base; rollover → carry-in + base; annual → the limit),
 * and `spentMinor` is the month's spend (year to date for annual) — so the
 * rule's percentages stay right for every period. `periodKind` and
 * `carryInMinor` let the card's words name the carried-in part (rollover) or
 * frame spend as year to date (annual); for a monthly budget they are the
 * constants 'monthly' and 0 and the copy is unchanged. The SQL layer fills
 * them from the budgets seam; the monthly constants are the documented
 * fallback for a row without a period fold.
 */
export const ruleBudgetDto = z.object({
  categoryId: z.string(),
  categoryName: z.string(),
  currency: z.string().length(3),
  budgetMinor: safeAmount,
  spentMinor: safeAmount,
  categoryIsFixed: z.boolean(),
  periodKind: budgetPeriodKindSchema,
  /** Unused allowance carried into the allowance (0 for monthly/annual). */
  carryInMinor: safeAmount,
})
export type RuleBudget = z.infer<typeof ruleBudgetDto>

/** Income/expense totals for one month, per currency. */
export const ruleMonthTotalsDto = z.object({
  month: monthInput,
  income: z.array(currencyTotalDto),
  expenses: z.array(currencyTotalDto),
})
export type RuleMonthTotals = z.infer<typeof ruleMonthTotalsDto>

/**
 * Everything the pure rules see for one month view. The SQL layer builds
 * this; rules/ consumes it; nothing else passes it around.
 */
export const insightsReadModelDto = z.object({
  month: monthInput,
  previousMonth: monthInput,
  currentTotals: ruleMonthTotalsDto,
  previousTotals: ruleMonthTotalsDto,
  /** The three months before `month`, ascending (m−3, m−2, m−1). */
  trailingTotals: z.array(ruleMonthTotalsDto),
  /** Expense totals per category per month across the 12-month window. */
  categoryMonths: z.array(ruleCategoryMonthDto),
  categoryStats: z.array(ruleCategoryStatsDto),
  /** The month's expense transactions (capped; largest first). */
  monthExpenses: z.array(ruleExpenseDto),
  /** The month's active budgets with their spend (budget-warning rule). */
  budgets: z.array(ruleBudgetDto),
})
export type InsightsReadModel = z.infer<typeof insightsReadModelDto>

/* --------------------------------------------------------------------- *
 * Inputs
 * --------------------------------------------------------------------- */

/** Service input: "today" arrives server-side in the user's zone (ADR-0006). */
export const insightsMonthQuery = z.strictObject({
  month: monthInput,
  today: isoDate,
})
export type InsightsMonthQuery = z.infer<typeof insightsMonthQuery>

/** What the CLIENT may send: at most the month; it defaults to today's. */
export const dashboardMonthFilters = z.strictObject({
  month: monthInput.optional(),
})
export type DashboardMonthFilters = z.infer<typeof dashboardMonthFilters>

/** Same shape as the dashboard filters — one month parameter either way. */
export const monthInsightsFilters = dashboardMonthFilters
export type MonthInsightsFilters = typeof dashboardMonthFilters
