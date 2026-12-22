/**
 * Insights read models against a real PostgreSQL (task 5.1, Architecture
 * §8): a hand-computed fixture proves AC7.2 (KPIs = the sums of the month's
 * listed transactions), AC7.4 (soft-deleted excluded, recurring-generated
 * included), fixed = recurring-generated OR is_fixed, the 12-month series
 * across a year boundary, top-8 + Other bucketing, month validation and
 * two-user isolation (ADR-0004). The insight cards run server-side over the
 * same SQL (task 5.2).
 *
 * `today` is injected into every call — no clock mocking (ADR-0006). NOW is
 * 2026-07-15T10:30Z → the IST day is 2026-07-15.
 */
import { beforeEach, beforeAll, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { eq } from 'drizzle-orm'
import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import {
  paymentCards,
  recurringRules,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import {
  budgetProgressForMonth,
  removeBudget,
  setBudget,
} from '../../src/features/budgets/server/service'
import {
  archiveCategory,
  createCategory,
  seedUserDefaults,
  listCategories,
  updateCategory,
} from '../../src/features/categories/server/service'
import {
  createTransaction,
  softDeleteTransaction,
} from '../../src/features/transactions/server/service'
import { getPaymentCard } from '../../src/features/payment-cards/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import {
  dashboardMonth,
  previewInvestmentMonth,
  monthInsights,
} from '../../src/features/insights/server/queries'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')
const TODAY = '2026-07-15'
const MONTH = '2026-07'

async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

async function category(
  scope: Scope,
  name: string,
  kind: 'expense' | 'income',
  isFixed = false,
): Promise<string> {
  const created = await createCategory(
    scope,
    { name, kind, color: '#3b82f6', icon: 'tag', isFixed },
    NOW,
  )
  return created.id
}

function addTxn(
  scope: Scope,
  categoryId: string,
  overrides: Record<string, unknown> = {},
) {
  return createTransaction(
    scope,
    {
      kind: 'expense',
      amount: '100',
      date: MONTH + '-02',
      categoryId,
      ...overrides,
    },
    NOW,
  )
}

/** A monthly ₹10,000 rule anchored on the 1st; materialises `dates`' posts. */
async function rentRule(scope: Scope, categoryId: string, startDate: string) {
  const [row] = await db
    .insert(recurringRules)
    .values({
      id: crypto.randomUUID(),
      userId: scope.userId,
      kind: 'expense',
      title: 'Rent',
      amountMinor: 1_000_000,
      currency: 'INR',
      categoryId,
      frequency: 'monthly',
      startDate,
      generateFromDate: startDate,
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .returning({ id: recurringRules.id })
  if (!row) throw new Error('rule insert returned no row')
  return row.id
}

async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected the call to throw an AppError')
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope
let food = ''
let rent = ''
let salary = ''

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('insights-a@example.test', 'User A')
  userB = await insertUser('insights-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  food = await category(scopeA, 'Food', 'expense')
  rent = await category(scopeA, 'Rent', 'expense', true) // is_fixed (AC2.7)
  salary = await category(scopeA, 'Salary', 'income')
})

/** The shared July fixture. Hand-computed INR sums for 2026-07:
 *  income  = 50,000 (salary)
 *  expense = food 1,000 + 2,000 (+ deleted 5,000 → EXCLUDED)
 *          + rent 10,000 (generated) + rent 500 (manual, is_fixed)
 *          = 13,500 → fixed 10,500 / variable 3,000
 *  June: food 1,000 (spike baseline + delta baseline). */
async function seedJulyFixture(): Promise<void> {
  await addTxn(scopeA, salary, {
    kind: 'income',
    amount: '50,000',
    date: '2026-07-05',
  })
  await addTxn(scopeA, food, { amount: '1,000', date: '2026-07-02' })
  await addTxn(scopeA, food, { amount: '2,000', date: '2026-07-03' })
  await addTxn(scopeA, rent, { amount: '500', date: '2026-07-20' })
  await addTxn(scopeA, food, { amount: '1,000', date: '2026-06-10' })
  // Soft-delete this ₹5,000 row (AC7.4: it must vanish from every sum).
  const trashed = await addTxn(scopeA, food, {
    amount: '5,000',
    date: '2026-07-10',
  })
  await softDeleteTransaction(scopeA, { id: trashed.id }, NOW)
  // Generated rent (AC7.4: recurring-generated rows ARE included): monthly
  // ₹10,000 rule anchored on 2026-07-01 → posts exactly the 07-01 occurrence.
  await rentRule(scopeA, rent, '2026-07-01')
  const run = await materializeForUser(scopeA, NOW)
  expect(run.transactionsCreated).toBe(1)
}

describe('dashboardMonth: KPIs and splits (AC7.2, AC7.3, AC7.4)', () => {
  test('card refunds reduce spending and budgets while repayments affect only cash flow', async () => {
    const cardId = crypto.randomUUID()
    await db.insert(paymentCards).values({
      id: cardId,
      userId: userA,
      name: 'Personal',
      currency: 'INR',
      openingDate: '2026-07-01',
      openingAmountMinor: 1200000,
    })
    await setBudget(scopeA, { categoryId: food, amount: '500' }, NOW)
    const common = { userId: userA, currency: 'INR', date: '2026-07-02' }
    const purchase = {
      ...common,
      kind: 'expense' as const,
      paymentMethod: 'card' as const,
      cardId,
      categoryId: food,
    }
    const payment = {
      ...common,
      kind: 'transfer' as const,
      paymentMethod: 'cash_bank' as const,
      cardId,
      categoryId: null,
    }
    await db.insert(transactionsTable).values([
      { ...purchase, id: crypto.randomUUID(), amountMinor: 300000 },
      {
        ...purchase,
        id: crypto.randomUUID(),
        amountMinor: 400000,
        isRefund: true,
      },
      { ...payment, id: crypto.randomUUID(), amountMinor: 1000000 },
      {
        ...payment,
        id: crypto.randomUUID(),
        amountMinor: 200000,
        date: '2026-08-01',
      },
      {
        ...payment,
        id: crypto.randomUUID(),
        amountMinor: 400000,
        deletedAt: NOW,
      },
      {
        ...common,
        id: crypto.randomUUID(),
        kind: 'income',
        amountMinor: 900000,
        categoryId: salary,
      },
      {
        ...common,
        id: crypto.randomUUID(),
        kind: 'expense',
        amountMinor: 10000,
        categoryId: rent,
        paymentMethod: 'cash_bank',
      },
      {
        ...common,
        id: crypto.randomUUID(),
        kind: 'expense',
        amountMinor: 20000,
        categoryId: rent,
        paymentMethod: null,
      },
    ])
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: -70000 },
    ])
    expect(view.kpis.savings).toEqual([
      { currency: 'INR', amountMinor: 970000 },
    ])
    expect(view.fixedVsVariable.variable).toEqual([
      { currency: 'INR', amountMinor: -100000 },
    ])
    expect(view.categories.slices).toContainEqual(
      expect.objectContaining({ categoryId: food, amountMinor: -100000 }),
    )
    expect(view.cashFlow).toEqual([
      { currency: 'INR', amountMinor: -110000, unknownExpenseCount: 1 },
    ])
    expect(
      (await dashboardMonth(scopeB, { month: MONTH, today: TODAY })).cashFlow,
    ).toEqual([])
    await updateCategory(scopeA, { id: food, isInvestment: true }, NOW)
    const preview = await previewInvestmentMonth(scopeA, {
      month: MONTH,
      today: TODAY,
    })
    expect(preview.contributions).toMatchObject([
      { categoryId: food, total: -100000 },
    ])
    expect(preview.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 30000 },
    ])
    expect(preview.cashFlow).toEqual(view.cashFlow)
    const august = await dashboardMonth(scopeA, {
      month: '2026-08',
      today: TODAY,
    })
    expect(august.kpis.expenses).toEqual([])
    expect(august.kpis.income).toEqual([])
    expect(august.cashFlow).toEqual([
      { currency: 'INR', amountMinor: -200000, unknownExpenseCount: 0 },
    ])
    expect(await budgetProgressForMonth(scopeA, MONTH)).toMatchObject([
      {
        categoryId: food,
        spentMinor: -100000,
        remainingMinor: 150000,
        status: 'ok',
      },
    ])
  })

  test('KPIs equal the hand-computed sums of the month, per currency', async () => {
    await seedJulyFixture()
    // A USD income row proves currencies never mix (direct insert: the
    // service creates rows in the user's currency only).
    await db.insert(transactionsTable).values({
      id: crypto.randomUUID(),
      userId: userA,
      kind: 'income',
      amountMinor: 10_000, // $100.00
      currency: 'USD',
      date: '2026-07-06',
      categoryId: salary,
      createdAt: NOW,
      updatedAt: NOW,
    })

    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.month).toBe(MONTH)
    expect(view.kpis.income).toEqual([
      { currency: 'INR', amountMinor: 5_000_000 },
      { currency: 'USD', amountMinor: 10_000 },
    ])
    expect(view.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 1_350_000 },
    ])
    expect(view.kpis.savings).toEqual([
      { currency: 'INR', amountMinor: 3_650_000 },
      { currency: 'USD', amountMinor: 10_000 },
    ])
    expect(view.kpis.savingsRate).toEqual([
      { currency: 'INR', rate: 0.73 },
      { currency: 'USD', rate: 1 },
    ])
  })

  test('soft-deleted rows are excluded; generated rows count as fixed', async () => {
    await seedJulyFixture()
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    // Fixed = generated rent (10,000) + is_fixed manual rent (500).
    expect(view.fixedVsVariable.fixed).toEqual([
      { currency: 'INR', amountMinor: 1_050_000 },
    ])
    expect(view.fixedVsVariable.variable).toEqual([
      { currency: 'INR', amountMinor: 300_000 },
    ])
    // The trashed ₹5,000 is gone; food carries only 1,000 + 2,000.
    const foodSlice = view.categories.slices.find(
      (slice) => slice.categoryId === food,
    )
    expect(foodSlice).toMatchObject({
      amountMinor: 300_000,
      transactionCount: 2,
    })
  })

  test('month-over-month deltas compare against the previous month', async () => {
    await seedJulyFixture()
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.deltas.expenses).toEqual([
      { currency: 'INR', amountMinor: 1_250_000, percent: 12.5 },
    ])
    expect(view.deltas.income).toEqual([
      { currency: 'INR', amountMinor: 5_000_000, percent: null },
    ])
  })

  test('spending by category ranks slices and buckets the rest', async () => {
    await seedJulyFixture()
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.categories.totals).toEqual([
      { currency: 'INR', amountMinor: 1_350_000 },
    ])
    expect(view.categories.slices).toEqual([
      {
        categoryId: rent,
        categoryName: 'Rent',
        categoryColor: '#3b82f6',
        categoryIcon: 'tag',
        currency: 'INR',
        amountMinor: 1_050_000,
        sharePercent: 1_050_000 / 1_350_000,
        transactionCount: 2,
      },
      {
        categoryId: food,
        categoryName: 'Food',
        categoryColor: '#3b82f6',
        categoryIcon: 'tag',
        currency: 'INR',
        amountMinor: 300_000,
        sharePercent: 300_000 / 1_350_000,
        transactionCount: 2,
      },
    ])
    expect(view.categories.other).toEqual([])
  })

  test('top 8 slices + Other bucketing (10 categories, hand-computed)', async () => {
    // cat1 ₹1,000 … cat10 ₹100: total ₹5,500, top 8 sum ₹5,200 → Other ₹300.
    const amounts = Array.from(
      { length: 10 },
      (_, index) => 1_000 - index * 100,
    )
    for (const [index, amount] of amounts.entries()) {
      const cat = await category(scopeA, `Bucket ${index + 1}`, 'expense')
      await addTxn(scopeA, cat, { amount: String(amount), date: '2026-07-08' })
    }
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.categories.slices).toHaveLength(8)
    expect(view.categories.slices[0]).toMatchObject({ amountMinor: 100_000 })
    expect(view.categories.slices[7]).toMatchObject({ amountMinor: 30_000 })
    expect(view.categories.other).toEqual([
      { currency: 'INR', amountMinor: 30_000 },
    ])
  })
})

describe('dashboardMonth: the 12-month series (AC7.3)', () => {
  test('twelve ascending months across a year boundary, no gaps', async () => {
    await addTxn(scopeA, food, { amount: '100', date: '2025-12-15' })
    await addTxn(scopeA, food, { amount: '150', date: '2026-01-20' })

    const view = await dashboardMonth(scopeA, {
      month: '2026-01',
      today: TODAY,
    })
    expect(view.series.months).toHaveLength(12)
    expect(view.series.months[0]?.month).toBe('2025-02')
    expect(view.series.months[10]).toEqual({
      month: '2025-12',
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 10_000 }],
    })
    expect(view.series.months[11]).toEqual({
      month: '2026-01',
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 15_000 }],
    })
  })

  test('a month outside the window does not leak in', async () => {
    await addTxn(scopeA, food, { amount: '100', date: '2025-07-15' })
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(
      view.series.months.find((entry) => entry.month === '2025-07'),
    ).toBeUndefined()
    expect(view.kpis.expenses).toEqual([])
  })
})

describe('monthInsights: cards over the same SQL (AC7.5)', () => {
  test('a food spike fires (June ₹1,000 → July ₹3,000)', async () => {
    await seedJulyFixture()
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.month).toBe(MONTH)
    expect(insights.cards).toEqual([
      {
        id: `category-spike:${food}:INR`,
        severity: 'warning',
        title: 'Food spending spiked',
        body: expect.stringContaining('₹3,000.00'),
        reason: expect.stringContaining('20%'),
        link: `/transactions?month=${MONTH}&categoryId=${food}&kind=expense`,
      },
    ])
  })

  test('an unusually large transaction fires with ≥ 5 priors (z > 3)', async () => {
    // Five identical ₹100 priors in June (inside the 6-month lookback) make
    // the category's stddev 0; the ₹10,000 July row is infinitely unusual.
    for (let day = 1; day <= 5; day++) {
      await addTxn(scopeA, food, {
        amount: '100',
        date: `2026-06-${String(day).padStart(2, '0')}`,
      })
    }
    const big = await addTxn(scopeA, food, {
      amount: '10,000',
      date: '2026-07-25',
    })
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    // The ₹10,000 July spend also trips the spike rule against June's
    // ₹500 — the runner lists spikes before large transactions.
    expect(insights.cards.map((card) => card.id)).toEqual([
      `category-spike:${food}:INR`,
      `large-transaction:${big.id}`,
    ])
    expect(insights.cards[1]?.severity).toBe('info')
    expect(insights.cards[1]?.link).toBe(
      `/transactions?month=${MONTH}&categoryId=${food}&kind=expense`,
    )
  })

  test('a savings-rate drop fires vs the trailing average', async () => {
    // April–June at a 50% rate; July at 40% → exactly a 10-point drop.
    for (const month of ['2026-04', '2026-05', '2026-06']) {
      await addTxn(scopeA, salary, {
        kind: 'income',
        amount: '2,000',
        date: `${month}-05`,
      })
      await addTxn(scopeA, food, { amount: '1,000', date: `${month}-06` })
    }
    await addTxn(scopeA, salary, {
      kind: 'income',
      amount: '2,000',
      date: '2026-07-05',
    })
    await addTxn(scopeA, food, { amount: '1,200', date: '2026-07-06' })

    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards.map((card) => card.id)).toEqual([
      'savings-rate-drop:INR',
    ])
  })

  test('a rollover budget card names the carried-in allowance (BUD-01)', async () => {
    const travel = await category(scopeA, 'Travel', 'expense')
    // The run's first month carries an explicit opening carry: allowance =
    // ₹10,000.00 carried in + ₹5,000.00 base = ₹15,000.00 (the roadmap's
    // carry fixture); ₹12,000.00 spent is exactly 80 % → warning.
    await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '5,000',
        month: MONTH,
        periodKind: 'rollover',
        openingCarry: '10,000',
      },
      NOW,
    )
    await addTxn(scopeA, travel, { amount: '12,000', date: `${MONTH}-05` })

    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    const card = insights.cards.find(
      (entry) => entry.id === `budget-warning:${travel}:INR`,
    )
    expect(card).toMatchObject({
      severity: 'warning',
      title: 'Travel budget reached 80%',
    })
    expect(card?.body).toBe(
      "You've spent ₹12,000.00 of your ₹15,000.00 Travel budget allowance (₹10,000.00 carried in) — ₹3,000.00 left.",
    )
    // The thresholds ran off the seam's status (against the allowance), not
    // recomputed from spent/base.
    expect(card?.reason).toContain('80%')
  })

  test('an annual budget card reads as year to date (BUD-01)', async () => {
    const travel = await category(scopeA, 'Travel', 'expense')
    await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '60,000',
        month: MONTH,
        periodKind: 'annual',
      },
      NOW,
    )
    // The annual fold counts spend from 1 January — the March row predates
    // the budget row and still counts (D6).
    await addTxn(scopeA, travel, { amount: '30,000', date: '2026-03-20' })
    await addTxn(scopeA, travel, { amount: '18,000', date: `${MONTH}-05` })

    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    const card = insights.cards.find(
      (entry) => entry.id === `budget-warning:${travel}:INR`,
    )
    expect(card).toMatchObject({
      severity: 'warning',
      title: 'Travel budget reached 80%',
    })
    expect(card?.body).toBe(
      "You've spent ₹48,000.00 of your ₹60,000.00 Travel annual budget, year to date — ₹12,000.00 left.",
    )
  })

  test('an empty month produces no cards and empty aggregates', async () => {
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.kpis).toEqual({
      income: [],
      expenses: [],
      savings: [],
      savingsRate: [],
    })
    expect(
      view.series.months.every(
        (entry) => entry.income.length === 0 && entry.expenses.length === 0,
      ),
    ).toBe(true)
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards).toEqual([])
  })
})

describe('validation and isolation', () => {
  test('rejects malformed months with a VALIDATION AppError', async () => {
    for (const badMonth of ['2026-13', 'junk', '2026-075', '26-07']) {
      const error = await appErrorOf(
        dashboardMonth(scopeA, { month: badMonth, today: TODAY }),
      )
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    }
  })

  test('user B sees none of user A’s data (ADR-0004)', async () => {
    await seedJulyFixture()
    const viewB = await dashboardMonth(scopeB, { month: MONTH, today: TODAY })
    expect(viewB.kpis.income).toEqual([])
    expect(viewB.kpis.expenses).toEqual([])
    expect(viewB.fixedVsVariable.fixed).toEqual([])
    expect(viewB.categories.slices).toEqual([])
    expect(
      viewB.series.months.every(
        (entry) => entry.income.length === 0 && entry.expenses.length === 0,
      ),
    ).toBe(true)
    const insightsB = await monthInsights(scopeB, {
      month: MONTH,
      today: TODAY,
    })
    expect(insightsB.cards).toEqual([])
  })
})

test('monthly investments follow expense category settings across renames', async () => {
  await seedUserDefaults(scopeA.userId)
  const seed = (await listCategories(scopeA, {})).find(
    (entry) => entry.name === 'Investments/SIP',
  )
  if (!seed) throw new Error('Missing seeded investment category')
  expect(seed.isInvestment).toBe(true)
  await updateCategory(scopeA, { id: seed.id, name: 'Index funds' }, NOW)
  await updateCategory(scopeA, { id: rent, isInvestment: true }, NOW)
  const foreignCategory = await createCategory(
    scopeB,
    {
      name: 'Funds',
      kind: 'expense',
      color: '#3b82f6',
      icon: 'tag',
      isInvestment: true,
    },
    NOW,
  )

  await addTxn(scopeA, seed.id, { amount: '350' })
  await addTxn(scopeA, rent, { amount: '250' })
  await addTxn(scopeA, food, { amount: '100' })
  await addTxn(scopeA, seed.id, { date: '2026-06-30' })
  await addTxn(scopeB, foreignCategory.id)
  const trashed = await addTxn(scopeA, seed.id)
  await softDeleteTransaction(scopeA, { id: trashed.id }, NOW)

  const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
  expect(view.investments).toEqual([{ currency: 'INR', amountMinor: 60_000 }])
  expect(view.kpis.expenses).toEqual([{ currency: 'INR', amountMinor: 70_000 }])
  await expect(
    updateCategory(scopeA, { id: salary, isInvestment: true }, NOW),
  ).rejects.toMatchObject({ code: 'VALIDATION' })
})

test('investment preview separates contributions without changing live reports', async () => {
  await updateCategory(scopeA, { id: rent, isInvestment: true }, NOW)
  await addTxn(scopeA, salary, { kind: 'income', amount: '100000' })
  await addTxn(scopeA, food, { amount: '40000', paymentMethod: 'cash_bank' })
  for (const amount of ['25000', '5000']) {
    await addTxn(scopeA, rent, { amount, paymentMethod: 'cash_bank' })
  }
  await addTxn(scopeA, rent, { date: '2026-08-01' })
  const input = { month: MONTH, today: TODAY }
  const view = await previewInvestmentMonth(scopeA, input)
  expect(view.kpis).toEqual({
    income: [{ currency: 'INR', amountMinor: 10_000_000 }],
    expenses: [{ currency: 'INR', amountMinor: 4_000_000 }],
    savings: [{ currency: 'INR', amountMinor: 6_000_000 }],
    savingsRate: [{ currency: 'INR', rate: 0.6 }],
  })
  expect(view.contributions).toMatchObject([
    { categoryId: rent, currency: 'INR', total: 3_000_000, txnCount: 2 },
  ])
  expect(view.cashFlow).toEqual([
    { currency: 'INR', amountMinor: 3_000_000, unknownExpenseCount: 0 },
  ])
  expect((await previewInvestmentMonth(scopeB, input)).contributions).toEqual(
    [],
  )
  expect((await dashboardMonth(scopeA, input)).kpis.expenses).toEqual([
    { currency: 'INR', amountMinor: 7_000_000 },
  ])
})

test('confirmed contributions survive category edits, with rollback and per-user isolation', async () => {
  await updateCategory(scopeA, { id: rent, isInvestment: true }, NOW)
  await setBudget(scopeA, { categoryId: rent, amount: '1000' }, NOW)
  await db
    .update(users)
    .set({ investmentReporting: true, investmentReviewed: true })
    .where(eq(users.id, userA))
  await expect(
    setBudget(scopeA, { categoryId: rent, amount: '500' }, NOW),
  ).rejects.toMatchObject({ code: 'VALIDATION' })
  const common = {
    userId: userA,
    currency: 'INR',
    date: '2026-07-02',
    paymentMethod: 'cash_bank' as const,
    kind: 'expense' as const,
  }
  await db.insert(transactionsTable).values([
    {
      id: crypto.randomUUID(),
      userId: userA,
      currency: 'INR',
      date: common.date,
      kind: 'income',
      amountMinor: 10_000_000,
      categoryId: salary,
    },
    {
      ...common,
      id: crypto.randomUUID(),
      amountMinor: 4_000_000,
      categoryId: food,
    },
    {
      ...common,
      id: crypto.randomUUID(),
      amountMinor: 2_500_000,
      categoryId: rent,
      isInvestment: true,
    },
    {
      ...common,
      id: crypto.randomUUID(),
      amountMinor: 500_000,
      categoryId: rent,
      isInvestment: true,
    },
  ])
  const input = { month: MONTH, today: TODAY }
  const view = await dashboardMonth(scopeA, input)
  expect(view.investmentReporting).toBe(true)
  expect(view.kpis.expenses).toEqual([
    { currency: 'INR', amountMinor: 4_000_000 },
  ])
  expect(view.kpis.savings).toEqual([
    { currency: 'INR', amountMinor: 6_000_000 },
  ])
  expect(view.kpis.savingsRate).toEqual([{ currency: 'INR', rate: 0.6 }])
  expect(view.investments).toEqual([
    { currency: 'INR', amountMinor: 3_000_000 },
  ])
  expect(view.cashFlow).toEqual([
    { currency: 'INR', amountMinor: 3_000_000, unknownExpenseCount: 0 },
  ])
  expect(view.categories.slices.map((row) => row.categoryId)).toEqual([food])
  expect(view.fixedVsVariable.fixed).toEqual([])
  expect(await budgetProgressForMonth(scopeA, MONTH)).toMatchObject([
    { categoryId: rent, spentMinor: 0, status: 'ok' },
  ])
  expect(await dashboardMonth(scopeB, input)).toMatchObject({
    investmentReporting: false,
    investments: [],
  })
  await updateCategory(scopeA, { id: rent, isInvestment: false }, NOW)
  await removeBudget(scopeA, { categoryId: rent }, NOW)
  await archiveCategory(scopeA, { id: rent }, NOW)
  expect(await dashboardMonth(scopeA, input)).toEqual(view)
  await db
    .update(users)
    .set({ investmentReporting: false })
    .where(eq(users.id, userA))
  const legacy = await dashboardMonth(scopeA, input)
  expect(legacy.kpis.expenses).toEqual([
    { currency: 'INR', amountMinor: 7_000_000 },
  ])
  expect(legacy.cashFlow).toEqual(view.cashFlow)
})

test('card investments, repayments, refunds and unknown methods preserve debt and cash flow', async () => {
  await db
    .update(users)
    .set({ investmentReporting: true, investmentReviewed: true })
    .where(eq(users.id, userA))
  const cardId = crypto.randomUUID()
  await db.insert(paymentCards).values({
    id: cardId,
    userId: userA,
    name: 'SIP',
    currency: 'INR',
    openingDate: '2026-07-01',
    openingAmountMinor: 0,
  })
  const common = {
    userId: userA,
    currency: 'INR',
    date: '2026-07-31',
    kind: 'expense' as const,
    categoryId: rent,
    isInvestment: true,
  }
  await db.insert(transactionsTable).values([
    {
      ...common,
      id: crypto.randomUUID(),
      amountMinor: 120_000,
      paymentMethod: 'card',
      cardId,
    },
    {
      ...common,
      id: crypto.randomUUID(),
      date: '2026-08-01',
      amountMinor: 20_000,
      isRefund: true,
      paymentMethod: 'card',
      cardId,
    },
    {
      ...common,
      id: crypto.randomUUID(),
      amountMinor: 10_000,
      paymentMethod: null,
    },
    {
      id: crypto.randomUUID(),
      userId: userA,
      currency: 'INR',
      date: common.date,
      kind: 'transfer',
      amountMinor: 40_000,
      cardId,
      paymentMethod: 'cash_bank',
      categoryId: null,
    },
  ])
  const july = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
  expect(july.investments).toEqual([{ currency: 'INR', amountMinor: 130_000 }])
  expect(july.cashFlow).toEqual([
    { currency: 'INR', amountMinor: -40_000, unknownExpenseCount: 1 },
  ])
  expect(july.kpis.savingsRate).toEqual([{ currency: 'INR', rate: null }])
  const august = await dashboardMonth(scopeA, {
    month: '2026-08',
    today: TODAY,
  })
  expect(august.investments).toEqual([
    { currency: 'INR', amountMinor: -20_000 },
  ])
  expect(august.cashFlow).toEqual([
    { currency: 'INR', amountMinor: 0, unknownExpenseCount: 0 },
  ])
  expect(august.categories.slices).toEqual([])
  expect(
    await getPaymentCard(scopeA, { id: cardId, asOf: '2026-08-01' }, NOW),
  ).toMatchObject({ outstandingMinor: 60_000 })
})
