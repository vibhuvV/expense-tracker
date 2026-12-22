/**
 * The budgets feature's shared period vocabulary (BUD-01, task 4.2): ONE
 * tuple constant, from which the Drizzle pgEnum (src/db/schema/budgets.ts)
 * and the Zod contracts both derive their types — the recurring feature's
 * pattern (features/recurring/contracts.ts), so the two can never drift.
 *
 * `budgetPeriodKindSchema` lives here rather than in schema.ts so the
 * health-score and MCP schemas can reuse the exact same union without
 * importing the budgets wire contracts; type equality against this tuple
 * is pinned in tests/unit/budgets/periods.test.ts.
 */
import { z } from 'zod'

/**
 * How a budget's allowance behaves over time (BUD-01 model rule 1):
 * `monthly` resets each month (the default — every existing row), `rollover`
 * carries positive remainder forward inside a contiguous run, `annual`
 * covers a calendar year with year-to-date spend. Mutually exclusive.
 */
export const BUDGET_PERIOD_KINDS = ['monthly', 'rollover', 'annual'] as const
export type BudgetPeriodKind = (typeof BUDGET_PERIOD_KINDS)[number]

/** The same union as a Zod schema — reused by the setBudget input (4.4),
 * the health score and the MCP schemas (plan §Contracts). */
export const budgetPeriodKindSchema = z.enum(BUDGET_PERIOD_KINDS)
