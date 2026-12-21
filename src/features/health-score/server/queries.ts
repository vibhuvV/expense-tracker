/**
 * Health-score assembly (task 8.4, Architecture §8): builds the pure
 * scorer's `HealthScoreInput` from EXISTING read models only — no SQL of
 * its own, no business logic. Four owned read seams run in parallel:
 *
 *  - insights `dashboardMonth` — the 12-month (month, kind, currency)
 *    series (window income/expense totals) and the month's fixed-vs-
 *    variable split (the fixed-cost total). One call serves both.
 *  - budgets `budgetProgressForMonth` — the month's budgeted categories
 *    with their budgets-feature statuses (ok/warning/at_limit/over), reused
 *    verbatim so the score can never drift from the budgets page.
 *  - recurring `listRules` (status: active) — the subscription-load
 *    rules; filtered here to kind='expense', INR and unexpired
 *    (endDate null or ≥ today — an expired rule generates nothing, so
 *    it must not inflate the load).
 *  - net-worth `getSeries` — the monthly as-of series (lookback + 1
 *    months so a full window has a baseline point).
 *
 * INR-only (documented stance shared with BACKLOG #36/#42, ADR-0005):
 * every component picks the INR row of a per-currency aggregate and
 * ignores the rest — nothing is ever summed across currencies. Net-worth
 * months without an INR total contribute no point (a USD-only month
 * would otherwise read as a zero net-worth point).
 *
 * ADR-0006: `today` arrives from the server function (the user's zone);
 * the score month is its `YYYY-MM` and the window is the six complete
 * months before it — the current month never leaks into the rate window.
 */
import type { Scope } from '../../../db/owned'
import { shiftMonth } from '../../../lib/dates'
import { budgetProgressForMonth } from '../../budgets/server/service'
import { dashboardMonth } from '../../insights/server/queries'
import { getSeries } from '../../net-worth/server/service'
import { listRules } from '../../recurring/server/service'
import {
  healthScoreQueryDto,
  type HealthScoreDto,
  type HealthScoreInput,
} from '../schema'
import { computeHealthScore, HEALTH_SCORE } from '../score'

/** Iteration 1 is single-currency (INR); other currencies are ignored. */
const INR = 'INR'

/** Series span: the six-month lookback plus the current month. */
const NET_WORTH_SERIES_MONTHS = HEALTH_SCORE.netWorthLookbackMonths + 1

/** The INR-only total of a per-currency aggregate (0 when absent). */
function inrTotal(
  totals: Array<{ currency: string; amountMinor?: number; netMinor?: number }>,
  field: 'amountMinor' | 'netMinor',
): number {
  const row = totals.find((total) => total.currency === INR)
  if (!row) return 0
  return field === 'amountMinor' ? (row.amountMinor ?? 0) : (row.netMinor ?? 0)
}

/**
 * AC16.1–AC16.3: the signed-in user's financial health score for their
 * current month. Validates the query, assembles the input from the four
 * read seams, and hands it to the pure scorer (which re-validates the
 * input against the feature schema).
 */
export async function healthScore(
  scope: Scope,
  input: unknown,
): Promise<HealthScoreDto> {
  const { today, now } = healthScoreQueryDto.parse(input)
  const month = today.slice(0, 7)

  // The window: the six COMPLETE months before the score month.
  const windowMonths = Array.from(
    { length: HEALTH_SCORE.windowMonths },
    (_, back) => shiftMonth(month, -(HEALTH_SCORE.windowMonths - back)),
  )

  const [dashboard, budgets, rulesPage, series] = await Promise.all([
    dashboardMonth(scope, { month, today }),
    budgetProgressForMonth(scope, month),
    listRules(scope, { status: 'active' }, today),
    getSeries(scope, { months: NET_WORTH_SERIES_MONTHS }, now),
  ])

  const months: HealthScoreInput['months'] = windowMonths.map((label) => {
    const point = dashboard.series.months.find((entry) => entry.month === label)
    return {
      month: label,
      incomeMinor: point ? inrTotal(point.income, 'amountMinor') : 0,
      expenseMinor: point ? inrTotal(point.expenses, 'amountMinor') : 0,
      hasExpenses:
        point?.expenses.some((total) => total.currency === INR) ?? false,
    }
  })

  const model: HealthScoreInput = {
    month,
    months,
    fixedCostMinor: inrTotal(dashboard.fixedVsVariable.fixed, 'amountMinor'),
    budgets: budgets
      .filter((budget) => budget.currency === INR)
      .map((budget) => ({
        categoryId: budget.categoryId,
        categoryName: budget.categoryName,
        status: budget.status,
      })),
    rules: rulesPage.items
      .filter(
        (rule) =>
          rule.kind === 'expense' &&
          !rule.isInvestment &&
          rule.currency === INR &&
          (rule.endDate === null || rule.endDate >= today),
      )
      .map((rule) => ({
        id: rule.id,
        title: rule.title,
        amountMinor: rule.amountMinor,
        frequency: rule.frequency,
      })),
    netWorth: series.points
      .filter((point) => point.totals.some((total) => total.currency === INR))
      .map((point) => ({
        month: point.month,
        netMinor: inrTotal(point.totals, 'netMinor'),
      })),
  }
  return computeHealthScore(model)
}
