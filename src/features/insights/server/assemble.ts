/**
 * Pure DTO assembly for the insights read models (Architecture §8). The SQL
 * layer hands over ALREADY-AGGREGATED grouped rows (every sum happened in
 * PostgreSQL with `SUM(amount_minor)::bigint` — ADR-0005); this module only
 * regroups those totals per currency, buckets the top-8 slices, fills the
 * 12-month axis and shapes the rules' read model. No SQL, no framework —
 * every function here is unit-testable without a database.
 *
 * All money values stay integer paise; derived sums go through sumMinor so
 * an overflow throws instead of silently rounding. Ratios (share percent,
 * savings rate, delta percent) are floats — display-only, rounded by the UI.
 */
import { shiftMonth } from '../../../lib/dates'
import { sumMinor } from '../../../lib/money'
import type {
  CurrencyDelta,
  CurrencyTotal,
  DashboardMonth,
  FixedVsVariable,
  InsightsReadModel,
  MonthDeltas,
  MonthKpis,
  RuleBudget,
  SavingsRate,
  SeriesMonth,
  SpendingByCategory,
} from '../schema'

/** How many category slices get their own row; the rest joins "Other". */
export const TOP_CATEGORY_COUNT = 8

/** One row of the (month, kind, currency) SQL aggregate. */
export interface MonthKindRow {
  month: string
  kind: 'expense' | 'income'
  currency: string
  total: number
}

/** One row of the (month, category, currency) SQL aggregate (expenses). */
export interface CategoryMonthRow {
  month: string
  categoryId: string
  categoryName: string
  categoryColor: string
  categoryIcon: string
  isInvestment: boolean
  currency: string
  txnCount: number
  total: number
}

/** One row of the (fixed, currency) SQL aggregate (current-month expenses). */
export interface FixedSplitRow {
  fixed: boolean
  currency: string
  total: number
}

/** One row of the per-category prior-amount stats SQL aggregate. */
export interface CategoryStatsRow {
  categoryId: string
  currency: string
  priorCount: number
  meanMinor: number
  stdDevMinor: number
}

/** One current-month expense transaction (z-score rule input). */
export interface ExpenseRow {
  id: string
  categoryId: string
  currency: string
  amountMinor: number
}

/** Everything the SQL layer fetched for one month view. */
export interface MonthRows {
  month: string
  monthKindRows: MonthKindRow[]
  categoryRows: CategoryMonthRow[]
  splitRows: FixedSplitRow[]
  statsRows: CategoryStatsRow[]
  expenseRows: ExpenseRow[]
}

/** Groups (currency, total) rows into CurrencyTotal[], currency code asc. */
export function totalsByCurrency(
  rows: Array<{ currency: string; total: number }>,
): CurrencyTotal[] {
  const map = new Map<string, number>()
  for (const row of rows) {
    map.set(row.currency, row.total)
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, amountMinor]) => ({ currency, amountMinor }))
}

function totalFor(totals: CurrencyTotal[], currency: string): number {
  return totals.find((total) => total.currency === currency)?.amountMinor ?? 0
}

/** AC7.2 KPIs: per-currency income, expenses, savings and savings rate. */
export function buildKpis(rows: MonthKindRow[], month: string): MonthKpis {
  const income = totalsByCurrency(
    rows.filter((row) => row.month === month && row.kind === 'income'),
  )
  const expenses = totalsByCurrency(
    rows.filter((row) => row.month === month && row.kind === 'expense'),
  )
  const currencies = [
    ...new Set([...income, ...expenses].map((t) => t.currency)),
  ]
  const savings: CurrencyTotal[] = []
  const savingsRate: SavingsRate[] = []
  for (const currency of currencies) {
    const incomeMinor = totalFor(income, currency)
    const expenseMinor = totalFor(expenses, currency)
    savings.push({
      currency,
      amountMinor: sumMinor(incomeMinor, -expenseMinor),
    })
    savingsRate.push({
      currency,
      // (income − expenses) / income; null when the month had no income.
      rate: incomeMinor > 0 ? (incomeMinor - expenseMinor) / incomeMinor : null,
    })
  }
  return { income, expenses, savings, savingsRate }
}

/** Month-over-month deltas: current vs previous month, per currency. */
export function buildDeltas(
  rows: MonthKindRow[],
  month: string,
  previousMonth: string,
): MonthDeltas {
  function deltasFor(kind: MonthKindRow['kind']): CurrencyDelta[] {
    const current = totalsByCurrency(
      rows.filter((row) => row.month === month && row.kind === kind),
    )
    const previous = totalsByCurrency(
      rows.filter((row) => row.month === previousMonth && row.kind === kind),
    )
    const currencies = [
      ...new Set([...current, ...previous].map((total) => total.currency)),
    ]
    return currencies.map((currency) => {
      const now = totalFor(current, currency)
      const before = totalFor(previous, currency)
      return {
        currency,
        amountMinor: sumMinor(now, -before),
        // A ratio against zero is meaningless — the UI shows "new".
        percent: before > 0 ? (now - before) / before : null,
      }
    })
  }
  return { income: deltasFor('income'), expenses: deltasFor('expense') }
}

/**
 * The 12-month series (AC7.3): every label in `months` (ascending, no gaps
 * — the chart axis) gets its per-currency income/expense totals, empty
 * arrays when the month had no data.
 */
export function buildSeries(
  rows: MonthKindRow[],
  months: string[],
): { months: SeriesMonth[] } {
  return {
    months: months.map((label) => ({
      month: label,
      income: totalsByCurrency(
        rows.filter((row) => row.month === label && row.kind === 'income'),
      ),
      expenses: totalsByCurrency(
        rows.filter((row) => row.month === label && row.kind === 'expense'),
      ),
    })),
  }
}

/**
 * Fixed vs variable split (AC7.3) of the month's expenses. The fixed flag
 * was computed IN SQL: recurring-generated OR is_fixed category.
 */
export function buildFixedVsVariable(rows: FixedSplitRow[]): FixedVsVariable {
  return {
    fixed: totalsByCurrency(rows.filter((row) => row.fixed)),
    variable: totalsByCurrency(rows.filter((row) => !row.fixed)),
  }
}

/**
 * Spending by category (AC7.3): top 8 slices per currency + an "Other"
 * bucket per currency. `totals` are the month's expense totals from the
 * (month, kind, currency) aggregate — the Other bucket is the exact integer
 * remainder (total − top-8), never re-summed from raw rows.
 */
export function buildSpendingByCategory(
  rows: CategoryMonthRow[],
  month: string,
  monthExpenseTotals: CurrencyTotal[],
): SpendingByCategory {
  const monthRows = rows.filter((row) => row.month === month)
  const currencies = [...new Set(monthRows.map((row) => row.currency))].sort()
  const slices: SpendingByCategory['slices'] = []
  const other: CurrencyTotal[] = []
  for (const currency of currencies) {
    const grandTotal = totalFor(monthExpenseTotals, currency)
    const ranked = monthRows
      .filter((row) => row.currency === currency)
      .sort((a, b) =>
        a.total !== b.total
          ? b.total - a.total
          : a.categoryId < b.categoryId
            ? -1
            : a.categoryId > b.categoryId
              ? 1
              : 0,
      )
    const top = ranked.slice(0, TOP_CATEGORY_COUNT)
    for (const row of top) {
      slices.push({
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        categoryColor: row.categoryColor,
        categoryIcon: row.categoryIcon,
        currency,
        amountMinor: row.total,
        sharePercent: grandTotal > 0 ? row.total / grandTotal : 0,
        transactionCount: row.txnCount,
      })
    }
    const topSum = top.reduce((sum, row) => sumMinor(sum, row.total), 0)
    const rest = sumMinor(grandTotal, -topSum)
    if (ranked.length > TOP_CATEGORY_COUNT && rest !== 0) {
      other.push({ currency, amountMinor: rest })
    }
  }
  return { slices, other, totals: monthExpenseTotals }
}

/**
 * The rules' read model: previous/trailing month labels derived here, so
 * the SQL layer only picks windows and the rules see a complete, pure
 * picture of one month view. `budgets` (Phase 6) arrives from the budgets
 * feature's read seam; the default keeps the function total for tests that
 * don't exercise the budget rule.
 */
export function buildReadModel(
  rows: MonthRows,
  budgets: RuleBudget[] = [],
): InsightsReadModel {
  const { month } = rows
  const previousMonth = shiftMonth(month, -1)
  const kpis = buildKpis(rows.monthKindRows, month)
  const trailingTotals = [3, 2, 1].map((back) => {
    const label = shiftMonth(month, -back)
    return {
      month: label,
      income: totalsByCurrency(
        rows.monthKindRows.filter(
          (row) => row.month === label && row.kind === 'income',
        ),
      ),
      expenses: totalsByCurrency(
        rows.monthKindRows.filter(
          (row) => row.month === label && row.kind === 'expense',
        ),
      ),
    }
  })
  const previousKpis = buildKpis(rows.monthKindRows, previousMonth)
  return {
    month,
    previousMonth,
    currentTotals: { month, income: kpis.income, expenses: kpis.expenses },
    previousTotals: {
      month: previousMonth,
      income: previousKpis.income,
      expenses: previousKpis.expenses,
    },
    trailingTotals,
    categoryMonths: rows.categoryRows.map((row) => ({
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      month: row.month,
      currency: row.currency,
      amountMinor: row.total,
    })),
    categoryStats: rows.statsRows,
    monthExpenses: rows.expenseRows,
    budgets,
  }
}

/** Until opt-in, show the existing estimate based on current category flags. */
function legacyInvestments(rows: MonthRows): CurrencyTotal[] {
  const investments = new Map<string, number>()
  for (const row of rows.categoryRows) {
    if (row.month === rows.month && row.isInvestment) {
      investments.set(
        row.currency,
        sumMinor(investments.get(row.currency) ?? 0, row.total),
      )
    }
  }
  return totalsByCurrency(
    Array.from(investments, ([currency, total]) => ({ currency, total })),
  )
}

/** The full dashboard payload for one month (server fn getDashboardMonth). */
export function buildDashboardMonth(
  rows: MonthRows,
  cashFlow: DashboardMonth['cashFlow'] = [],
  contributions?: CurrencyTotal[],
): DashboardMonth {
  const months: string[] = []
  for (let back = 11; back >= 0; back--) {
    months.push(shiftMonth(rows.month, -back))
  }
  const kpis = buildKpis(rows.monthKindRows, rows.month)
  // AC7.2 (FIN-01): income after spending and investments — savings minus
  // contributions, per currency. Present only once contributions have left
  // consumption (after opt-in): before opt-in they are still inside kpis
  // expenses and subtracting them again would double-count. A contribution
  // is an expense, so every contribution currency also has savings; the
  // savings lines cover all of them (a no-contribution currency keeps its
  // full savings).
  const afterSpendingAndInvestments =
    contributions === undefined
      ? undefined
      : kpis.savings.map(({ currency }) => ({
          currency,
          amountMinor: sumMinor(
            totalFor(kpis.savings, currency),
            -totalFor(contributions, currency),
          ),
        }))
  return {
    month: rows.month,
    kpis,
    cashFlow: cashFlow.map((total) => ({
      ...total,
      amountMinor: sumMinor(0, total.amountMinor),
    })),
    investmentReporting: contributions !== undefined,
    investments: contributions ?? legacyInvestments(rows),
    ...(afterSpendingAndInvestments && { afterSpendingAndInvestments }),
    deltas: buildDeltas(
      rows.monthKindRows,
      rows.month,
      shiftMonth(rows.month, -1),
    ),
    fixedVsVariable: buildFixedVsVariable(rows.splitRows),
    series: buildSeries(rows.monthKindRows, months),
    categories: buildSpendingByCategory(
      rows.categoryRows,
      rows.month,
      kpis.expenses,
    ),
  }
}
