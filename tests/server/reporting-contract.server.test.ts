/**
 * The FIN-01 reporting contract suite (Architecture §8): the December
 * fixture is built through the REAL services and then held to the roadmap's
 * numbers on EVERY surface — dashboard, budgets, calendar, CSV export, the
 * paginated list and MCP. Scenarios S1–S10 from
 * docs/FIN_01_REPORTING_CONTRACT_PLAN.md. One assertion style throughout:
 * hand-computed INR paise, never summed across currencies (ADR-0005).
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'

vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { db } from '../../src/db/client'
import { transactions, users } from '../../src/db/schema'
import type { Scope } from '../../src/db/owned'
import { dashboardMonth } from '../../src/features/insights/server/queries'
import {
  budgetProgressForMonth,
  listForMonth,
} from '../../src/features/budgets/server/service'
import { calendarMonth } from '../../src/features/recurring/server/queries'
import {
  createTransaction,
  exportTransactionsCsv,
  listTransactions,
  restoreTransaction,
  softDeleteTransaction,
} from '../../src/features/transactions/server/service'
import {
  createPaymentCard,
  listPaymentCards,
} from '../../src/features/payment-cards/server/service'
import { createRule } from '../../src/features/recurring/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import { createCategory } from '../../src/features/categories/server/service'
import {
  createGoal,
  updateGoal,
  addGoalEntry,
  withdrawGoalEntry,
} from '../../src/features/goals/server/service'
import {
  getMcpDashboardSummary,
  getMcpTransactions,
} from '../../src/features/mcp/server/service'
import { setupTestDb, truncateAll } from '../helpers/db'
import {
  buildDecemberFixture,
  createExpenseCategory,
  createReportingUser,
  DECEMBER,
  FIXTURE_NOW,
  MONTH,
  MONTH_END,
} from '../helpers/reporting-fixture'

beforeAll(async () => {
  await setupTestDb()
})
beforeEach(async () => {
  await truncateAll()
})

/** The one INR line a surface reports for this fixture's single currency. */
const INR = (amountMinor: number) => [{ currency: 'INR', amountMinor }]

function oneInr(totals: Array<{ currency: string; amountMinor: number }>) {
  expect(totals).toHaveLength(1)
  expect(totals[0]?.currency).toBe('INR')
  return totals[0]?.amountMinor ?? 0
}

/** Signed view of one recorded row: a refund reverses its outlay. */
function signedAmount(
  kind: string,
  isRefund: boolean | undefined,
  amountMinor: number,
): number {
  return kind === 'expense' && isRefund ? -amountMinor : amountMinor
}

interface SignedTotals {
  spending: number
  contributions: number
  income: number
  transfers: number
}

/** Walks the UI list (3 pages of 8) summing signed rows per classification. */
async function uiSignedTotals(scope: Scope): Promise<SignedTotals> {
  const totals: SignedTotals = {
    spending: 0,
    contributions: 0,
    income: 0,
    transfers: 0,
  }
  let cursor: string | undefined
  let pages = 0
  do {
    const page = await listTransactions(scope, {
      month: MONTH,
      pageSize: 8,
      ...(cursor ? { cursor } : {}),
    })
    for (const row of page.items) {
      const signed = signedAmount(row.kind, row.isRefund, row.amountMinor)
      if (row.kind === 'income') totals.income += signed
      else if (row.kind === 'transfer') totals.transfers += signed
      else if (row.reportingClassification === 'investment') {
        totals.contributions += signed
      } else totals.spending += signed
    }
    cursor = page.nextCursor ?? undefined
    pages += 1
  } while (cursor)
  expect(pages).toBeGreaterThanOrEqual(3) // 20 rows really span pages
  return totals
}

/** Walks the MCP list (4 pages of 5) using the signed wire field (FIN-01). */
async function mcpSignedTotals(scope: Scope): Promise<SignedTotals> {
  const totals: SignedTotals = {
    spending: 0,
    contributions: 0,
    income: 0,
    transfers: 0,
  }
  let cursor: string | undefined
  let pages = 0
  do {
    const page = await getMcpTransactions(scope, {
      from: `${MONTH}-01`,
      to: MONTH_END,
      limit: 5,
      ...(cursor ? { cursor } : {}),
    })
    for (const row of page.items) {
      if (row.kind === 'income') totals.income += row.signedAmountMinor
      else if (row.kind === 'transfer')
        totals.transfers += row.signedAmountMinor
      else if (row.reportingClassification === 'investment') {
        totals.contributions += row.signedAmountMinor
      } else totals.spending += row.signedAmountMinor
    }
    cursor = page.nextCursor ?? undefined
    pages += 1
  } while (cursor)
  expect(pages).toBe(4) // 20 rows at 5 per page
  return totals
}

/** The RFC 4180 document has no quoted commas in this fixture's fields. */
function csvRows(csv: string): string[][] {
  return csv
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\r\n')
    .map((line) =>
      line.split(',').map((field) => field.replace(/^"(.*)"$/, '$1')),
    )
}

function csvTotals(csv: string): SignedTotals {
  const totals: SignedTotals = {
    spending: 0,
    contributions: 0,
    income: 0,
    transfers: 0,
  }
  for (const row of csvRows(csv).slice(1)) {
    const amount = Math.round(Number.parseFloat(row[3] ?? '') * 100)
    const signed = signedAmount(row[1] ?? '', row[10] === 'yes', amount)
    if (row[1] === 'income') totals.income += signed
    else if (row[1] === 'transfer') totals.transfers += signed
    else if (row[11] === 'investment') totals.contributions += signed
    else totals.spending += signed
  }
  return totals
}

/** Posted-only month grid totals (today is month end: no projections). */
async function calendarTotals(scope: Scope) {
  const cal = await calendarMonth(scope, { month: MONTH, today: MONTH_END })
  // A day carries [] for kinds with no rows that day; this fixture is INR
  // only, so anything else is a bug the sum must not swallow.
  const sum = (lines: Array<{ currency: string; amountMinor: number }>) => {
    for (const line of lines) {
      expect(line.currency).toBe('INR')
    }
    return lines.reduce((sum, line) => sum + line.amountMinor, 0)
  }
  let income = 0
  let expense = 0
  let investment = 0
  for (const day of cal.days) {
    income += sum(day.income)
    expense += sum(day.expense)
    investment += sum(day.investment ?? [])
  }
  return { income, expense, investment }
}

/** The cards' summed outstanding on the given day (default: month end). */
async function totalOutstanding(
  scope: Scope,
  asOf: string = MONTH_END,
): Promise<number> {
  const page = await listPaymentCards(scope, { asOf }, FIXTURE_NOW)
  return page.items.reduce((sum, card) => sum + (card.outstandingMinor ?? 0), 0)
}

describe('S1 — the December fixture on every surface', () => {
  test('the dashboard and MCP reproduce the roadmap snapshot exactly', async () => {
    const scope = await createReportingUser('dec-main')
    await buildDecemberFixture(scope)

    const view = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(view.investmentReporting).toBe(true)
    expect(view.kpis.income).toEqual(INR(DECEMBER.incomeMinor))
    expect(view.kpis.expenses).toEqual(INR(DECEMBER.consumptionMinor))
    expect(view.kpis.savings).toEqual(INR(DECEMBER.savingsMinor))
    // Same integer dividend the assembly divides — the identical double.
    expect(view.kpis.savingsRate).toEqual([
      { currency: 'INR', rate: DECEMBER.savingsRate },
    ])
    expect(view.investments).toEqual(INR(DECEMBER.contributionsMinor))
    expect(view.afterSpendingAndInvestments).toEqual(
      INR(DECEMBER.afterSpendingAndInvestmentsMinor),
    )
    expect(view.cashFlow).toEqual([
      {
        currency: 'INR',
        amountMinor: DECEMBER.cashFlowMinor,
        unknownExpenseCount: 0,
      },
    ])

    const budgets = await budgetProgressForMonth(scope, MONTH)
    expect(budgets).toHaveLength(9)
    expect(budgets.reduce((sum, budget) => sum + budget.budgetMinor, 0)).toBe(
      DECEMBER.budgetLimitsMinor,
    )
    // Spent is signed consumption with refunds netted: positive = spent.
    expect(budgets.reduce((sum, budget) => sum + budget.spentMinor, 0)).toBe(
      DECEMBER.budgetedConsumptionMinor,
    )
    const monthView = await listForMonth(scope, { month: MONTH })
    expect(monthView.unbudgeted).toHaveLength(1)
    expect(monthView.unbudgeted[0]).toMatchObject({
      categoryName: 'Health',
      spentMinor: DECEMBER.unbudgetedMinor,
    })

    const summary = await getMcpDashboardSummary(
      scope,
      { month: MONTH },
      FIXTURE_NOW,
    )
    expect(summary.investmentReporting).toBe(true)
    expect(summary.income[0]).toMatchObject({
      currency: 'INR',
      amountMinor: DECEMBER.incomeMinor,
    })
    expect(summary.expenses[0]).toMatchObject({
      amountMinor: DECEMBER.consumptionMinor,
    })
    expect(summary.net[0]).toMatchObject({
      amountMinor: DECEMBER.savingsMinor,
    })
    expect(summary.investments[0]).toMatchObject({
      amountMinor: DECEMBER.contributionsMinor,
    })
    expect(summary.incomeAfterSpendingAndInvestments).toEqual([
      {
        currency: 'INR',
        amountMinor: DECEMBER.afterSpendingAndInvestmentsMinor,
        amountDisplay: expect.any(String),
      },
    ])
    expect(summary.cashFlow).toEqual([
      {
        currency: 'INR',
        amountMinor: DECEMBER.cashFlowMinor,
        amountDisplay: expect.any(String),
        complete: true,
        unknownExpenseCount: 0,
      },
    ])
    expect(summary.budgets).toHaveLength(9)
  })
})

describe('S2 — a card purchase repaid in full', () => {
  test('one transfer, full consumption, zero residual debt', async () => {
    const scope = await createReportingUser('s2-repay')
    const categoryId = await createExpenseCategory(scope)
    const card = await createPaymentCard(
      scope,
      {
        name: 'Solo',
        lastFour: '4444',
        openingDate: `${MONTH}-01`,
        openingAmount: '0.00',
      },
      FIXTURE_NOW,
    )
    await createTransaction(
      scope,
      {
        kind: 'expense',
        categoryId,
        amount: '1,000.00',
        date: `${MONTH}-05`,
        paymentMethod: 'card',
        cardId: card.id,
      },
      FIXTURE_NOW,
    )
    await createTransaction(
      scope,
      {
        kind: 'transfer',
        amount: '1,000.00',
        date: `${MONTH}-06`,
        // The wire is explicit: a repayment is paid from Cash & Bank.
        paymentMethod: 'cash_bank',
        cardId: card.id,
      },
      FIXTURE_NOW,
    )

    const view = await dashboardMonth(scope, { month: MONTH, today: MONTH_END })
    expect(view.kpis.expenses).toEqual(INR(1_00_000))
    expect(view.cashFlow[0]).toMatchObject({
      amountMinor: -1_00_000,
      unknownExpenseCount: 0,
    })
    const transfers = await listTransactions(scope, {
      month: MONTH,
      kind: 'transfer',
    })
    expect(transfers.items).toHaveLength(1)
    expect(await totalOutstanding(scope)).toBe(0)
  })
})

describe('S3 — refunds', () => {
  test('same month: consumption drops and debt follows; later month: an adjustment', async () => {
    const scope = await createReportingUser('s3-refund')
    const categoryId = await createExpenseCategory(scope)
    const card = await createPaymentCard(
      scope,
      {
        name: 'Solo',
        lastFour: '4444',
        openingDate: `${MONTH}-01`,
        openingAmount: '0.00',
      },
      FIXTURE_NOW,
    )
    const add = (input: Record<string, unknown>) =>
      createTransaction(scope, input, FIXTURE_NOW)
    await add({
      kind: 'expense',
      categoryId,
      amount: '1,000.00',
      date: `${MONTH}-05`,
      paymentMethod: 'card',
      cardId: card.id,
    })
    await add({
      kind: 'expense',
      categoryId,
      amount: '200.00',
      date: `${MONTH}-06`,
      paymentMethod: 'card',
      cardId: card.id,
      isRefund: true,
    })
    const december = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(december.kpis.expenses).toEqual(INR(80_000))
    expect(await totalOutstanding(scope)).toBe(80_000)

    // A December purchase refunded in JANUARY: January carries the −200
    // adjustment; December is never rewritten.
    await add({
      kind: 'expense',
      categoryId,
      amount: '500.00',
      date: `${MONTH}-10`,
      paymentMethod: 'card',
      cardId: card.id,
    })
    await add({
      kind: 'expense',
      categoryId,
      amount: '200.00',
      date: '2027-01-05',
      paymentMethod: 'card',
      cardId: card.id,
      isRefund: true,
    })
    const january = await dashboardMonth(scope, {
      month: '2027-01',
      today: '2027-01-31',
    })
    expect(january.kpis.expenses).toEqual(INR(-20_000))
    const decemberAgain = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(decemberAgain.kpis.expenses).toEqual(INR(1_30_000))
    // Debt through 31 December cannot see the January refund yet.
    expect(await totalOutstanding(scope)).toBe(1_30_000)
    expect(await totalOutstanding(scope, '2027-01-31')).toBe(1_10_000)
  })
})

describe('S4 — goals are not money', () => {
  test('funding, withdrawing and renaming a goal move no figure, create no row', async () => {
    const scope = await createReportingUser('s4-goals')
    const incomeCategory = await createCategory(
      scope,
      { name: 'Salary', kind: 'income', color: '#3b82f6', icon: 'tag' },
      FIXTURE_NOW,
    )
    await createTransaction(
      scope,
      {
        kind: 'income',
        categoryId: incomeCategory.id,
        amount: '1,000.00',
        date: `${MONTH}-01`,
      },
      FIXTURE_NOW,
    )
    const before = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    const calendarBefore = await calendarTotals(scope)

    const goal = await createGoal(
      scope,
      { name: 'Emergency', target: '1,00,000' },
      FIXTURE_NOW,
    )
    await addGoalEntry(
      scope,
      { goalId: goal.id, amount: '5,000', date: `${MONTH}-10` },
      FIXTURE_NOW,
    )
    await withdrawGoalEntry(
      scope,
      { goalId: goal.id, amount: '1,000', date: `${MONTH}-12` },
      FIXTURE_NOW,
    )
    await updateGoal(
      scope,
      { id: goal.id, name: 'Emergency fund' },
      FIXTURE_NOW,
    )

    const after = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(after.kpis).toEqual(before.kpis)
    expect(after.cashFlow).toEqual(before.cashFlow)
    expect(after.investments).toEqual(before.investments)
    expect(after.afterSpendingAndInvestments).toEqual(
      before.afterSpendingAndInvestments,
    )
    expect(await calendarTotals(scope)).toEqual(calendarBefore)
    const rows = await listTransactions(scope, { month: MONTH })
    expect(rows.items).toHaveLength(1)
    expect(rows.items[0]?.kind).toBe('income')
  })
})

describe('S5 — a contribution from a rule', () => {
  test('posts once; a second run and a concurrent race add nothing', async () => {
    const scope = await createReportingUser('s5-rule')
    const categoryId = await createCategory(
      scope,
      {
        name: 'Mutual Funds',
        kind: 'expense',
        color: '#3b82f6',
        icon: 'tag',
        isInvestment: true,
      },
      FIXTURE_NOW,
    )
    await createRule(
      scope,
      {
        kind: 'expense',
        title: 'SIP',
        amountMinor: 25_00_000,
        currency: 'INR',
        categoryId: categoryId.id,
        frequency: 'monthly',
        startDate: `${MONTH}-20`,
      },
      FIXTURE_NOW,
    )
    const first = await materializeForUser(scope, FIXTURE_NOW)
    expect(first.transactionsCreated).toBe(1)
    // The day stamp short-circuits the same-day rerun.
    const second = await materializeForUser(scope, FIXTURE_NOW)
    expect(second).toMatchObject({ transactionsCreated: 0, skipped: true })

    // Racing runs with the stamp cleared: the ledger row is inserted first,
    // so the loser finds the occurrence settled (Architecture §6).
    await db
      .update(users)
      .set({ lastRecurringRunOn: null })
      .where(eq(users.id, scope.userId))
    const raced = await Promise.all([
      materializeForUser(scope, FIXTURE_NOW),
      materializeForUser(scope, FIXTURE_NOW),
    ])
    // The occurrence is already settled in the ledger: racing reruns add
    // nothing, whatever order they land in.
    expect(raced.reduce((sum, run) => sum + run.transactionsCreated, 0)).toBe(0)
    const rows = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.userId, scope.userId))
    expect(rows).toHaveLength(1)

    const view = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(view.investments).toEqual(INR(25_00_000))
    expect(view.afterSpendingAndInvestments).toEqual(INR(-25_00_000))
  })
})

describe('S6 — pagination parity', () => {
  test('pages, CSV, budgets and calendar each sum to the dashboard figures', async () => {
    const scope = await createReportingUser('dec-pages')
    await buildDecemberFixture(scope)
    const view = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })

    const expected: SignedTotals = {
      spending: DECEMBER.consumptionMinor,
      contributions: DECEMBER.contributionsMinor,
      income: DECEMBER.incomeMinor,
      transfers: DECEMBER.repaymentsMinor,
    }
    expect(await uiSignedTotals(scope)).toEqual(expected)
    expect(
      csvTotals((await exportTransactionsCsv(scope, { month: MONTH })).csv),
    ).toEqual(expected)
    expect(await mcpSignedTotals(scope)).toEqual(expected)

    expect(await calendarTotals(scope)).toEqual({
      income: DECEMBER.incomeMinor,
      expense: DECEMBER.consumptionMinor,
      investment: DECEMBER.contributionsMinor,
    })
    const budgets = await budgetProgressForMonth(scope, MONTH)
    expect(budgets.reduce((sum, budget) => sum + budget.spentMinor, 0)).toBe(
      DECEMBER.budgetedConsumptionMinor,
    )
    expect(oneInr(view.kpis.expenses)).toBe(DECEMBER.consumptionMinor)
  })
})

describe('S7 — incomplete data', () => {
  test('an unknown method stays consumption but flags cash flow incomplete', async () => {
    const scope = await createReportingUser('s7-unknown')
    const categoryId = await createExpenseCategory(scope)
    // The legacy unknown state: payment method never assigned.
    await db.insert(transactions).values({
      id: randomUUID(),
      userId: scope.userId,
      kind: 'expense',
      categoryId,
      date: `${MONTH}-10`,
      amountMinor: 30_000,
      currency: 'INR',
      updatedAt: FIXTURE_NOW,
    })

    const view = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(view.kpis.expenses).toEqual(INR(30_000))
    expect(view.cashFlow).toEqual([
      { currency: 'INR', amountMinor: 0, unknownExpenseCount: 1 },
    ])
    const summary = await getMcpDashboardSummary(
      scope,
      { month: MONTH },
      FIXTURE_NOW,
    )
    expect(summary.cashFlow).toEqual([
      {
        currency: 'INR',
        amountMinor: 0,
        amountDisplay: expect.any(String),
        complete: false,
        unknownExpenseCount: 1,
      },
    ])
  })
})

describe('S8 — reporting off', () => {
  test('contributions stay consumption; the residual is absent, not zero', async () => {
    const scope = await createReportingUser('s8-off', false)
    const sipCategory = await createCategory(
      scope,
      {
        name: 'Mutual Funds',
        kind: 'expense',
        color: '#3b82f6',
        icon: 'tag',
        isInvestment: true,
      },
      FIXTURE_NOW,
    )
    await createTransaction(
      scope,
      {
        kind: 'expense',
        categoryId: sipCategory.id,
        amount: '25,000.00',
        date: `${MONTH}-10`,
      },
      FIXTURE_NOW,
    )

    const view = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(view.investmentReporting).toBe(false)
    expect(view.kpis.expenses).toEqual(INR(25_00_000))
    expect(view.investments).toEqual(INR(25_00_000))
    expect(view.afterSpendingAndInvestments).toBeUndefined()

    const summary = await getMcpDashboardSummary(
      scope,
      { month: MONTH },
      FIXTURE_NOW,
    )
    expect(summary.investmentReporting).toBe(false)
    expect(summary.incomeAfterSpendingAndInvestments).toEqual([])
    expect(summary.investments[0]).toMatchObject({ amountMinor: 25_00_000 })
  })
})

describe('S9 — two users', () => {
  test("user B's rows never move user A's figures", async () => {
    const a = await createReportingUser('nine-a')
    const b = await createReportingUser('nine-b')
    await buildDecemberFixture(a)
    const fixtureB = await buildDecemberFixture(b)
    await createTransaction(
      b,
      {
        kind: 'income',
        categoryId: fixtureB.category.salary,
        amount: '50,000.00',
        date: `${MONTH}-21`,
      },
      FIXTURE_NOW,
    )

    const viewA = await dashboardMonth(a, { month: MONTH, today: MONTH_END })
    expect(viewA.kpis.income).toEqual(INR(DECEMBER.incomeMinor))
    expect(viewA.kpis.expenses).toEqual(INR(DECEMBER.consumptionMinor))
    expect(viewA.cashFlow[0]?.amountMinor).toBe(DECEMBER.cashFlowMinor)
    const viewB = await dashboardMonth(b, { month: MONTH, today: MONTH_END })
    expect(viewB.kpis.income).toEqual(INR(DECEMBER.incomeMinor + 50_00_000))
  })
})

describe('S10 — trash and restore', () => {
  test('a soft-deleted row leaves every surface and returns on restore', async () => {
    const scope = await createReportingUser('ten-trash')
    const categoryId = await createExpenseCategory(scope)
    const incomeCategory = await createCategory(
      scope,
      { name: 'Salary', kind: 'income', color: '#3b82f6', icon: 'tag' },
      FIXTURE_NOW,
    )
    await createTransaction(
      scope,
      {
        kind: 'income',
        categoryId: incomeCategory.id,
        amount: '1,000.00',
        date: `${MONTH}-01`,
      },
      FIXTURE_NOW,
    )
    const expense = await createTransaction(
      scope,
      {
        kind: 'expense',
        categoryId,
        amount: '200.00',
        date: `${MONTH}-05`,
      },
      FIXTURE_NOW,
    )
    const before = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(before.kpis.expenses).toEqual(INR(20_000))

    await softDeleteTransaction(scope, { id: expense.id }, FIXTURE_NOW)
    const after = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(after.kpis.expenses).toEqual([])
    expect(
      (await listTransactions(scope, { month: MONTH })).items,
    ).toHaveLength(1)
    expect(
      csvRows((await exportTransactionsCsv(scope, { month: MONTH })).csv),
    ).toHaveLength(2) // header + the income row only
    const mcpPage = await getMcpTransactions(scope, {
      from: `${MONTH}-01`,
      to: MONTH_END,
    })
    expect(mcpPage.items).toHaveLength(1)
    expect((await calendarTotals(scope)).expense).toBe(0)

    await restoreTransaction(scope, { id: expense.id }, FIXTURE_NOW)
    const restored = await dashboardMonth(scope, {
      month: MONTH,
      today: MONTH_END,
    })
    expect(restored.kpis.expenses).toEqual(INR(20_000))
    expect(
      (
        await getMcpTransactions(scope, {
          from: `${MONTH}-01`,
          to: MONTH_END,
        })
      ).items,
    ).toHaveLength(2)
  })
})
