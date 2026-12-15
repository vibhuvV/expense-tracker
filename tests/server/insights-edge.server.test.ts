/**
 * Insights read-model EDGE cases against a real PostgreSQL (task 5.5,
 * Architecture §8) — the far side of what tests/server/insights.server.test.ts
 * covers. Hand-computed fixtures prove:
 *
 * - ADR-0005: totals stay PER CURRENCY in every read model (KPIs, deltas,
 *   series, fixed/variable, slices) — nothing is ever summed across.
 * - AC7.3: the 12-month series across a year boundary AND around leap
 *   February 2024 (2024-02-29 buckets under 2024-02; 2024-03-01 does not).
 * - AC7.4: soft-deleted rows vanish from KPIs, series, slices, the fixed
 *   split AND the z-score baseline, while recurring-generated rows are
 *   included everywhere.
 * - AC7.3/§8: fixed = is_fixed category OR recurring-generated — each path
 *   alone and both together, never double-counted, income never classified.
 * - AC7.3: top-8 + Other — exactly 8 categories, a tie at the 8th/9th
 *   boundary (categoryId breaks it), income categories never leaking.
 * - AC7.5: the spike boundary (≥ +20% AND ≥ ₹500) proven through SQL-GROUPED
 *   paise sums, crore-scale included; the z-score lookback window (month−6
 *   in, month−7 out) and per-user stats isolation; savings-rate shapes with
 *   zero/negative income; the slope rule's window discipline.
 * - Month validation: future and far-past months give an EMPTY-BUT-VALID
 *   payload; `today` and extra keys are validated.
 *
 * `today` is injected into every call — no clock mocking (ADR-0006). NOW is
 * 2026-07-15T10:30Z → the IST day is 2026-07-15.
 */
import { beforeEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { sql } from 'drizzle-orm'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import {
  recurringRules,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import { createCategory } from '../../src/features/categories/server/service'
import {
  createTransaction,
  softDeleteTransaction,
} from '../../src/features/transactions/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import {
  dashboardMonth,
  monthInsights,
} from '../../src/features/insights/server/queries'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')
const TODAY = '2026-07-15'
const MONTH = '2026-07'
const PREVIOUS = '2026-06'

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

/** A raw transaction row when the service's parsing would be in the way
 *  (foreign currencies, crore-scale paise, pre-deleted rows). */
async function rawTxn(
  userId: string,
  categoryId: string,
  fields: {
    kind?: 'expense' | 'income'
    amountMinor: number
    currency?: string
    date: string
    deletedAt?: Date
  },
): Promise<string> {
  const id = crypto.randomUUID()
  await db.insert(transactionsTable).values({
    id,
    userId,
    kind: fields.kind ?? 'expense',
    amountMinor: fields.amountMinor,
    currency: fields.currency ?? 'INR',
    date: fields.date,
    categoryId,
    deletedAt: fields.deletedAt ?? null,
    createdAt: NOW,
    updatedAt: NOW,
  })
  return id
}

/** A monthly rule with a configurable amount; materialises its posts. */
async function monthlyRule(
  scope: Scope,
  categoryId: string,
  amountMinor: number,
  startDate: string,
): Promise<string> {
  const [row] = await db
    .insert(recurringRules)
    .values({
      id: crypto.randomUUID(),
      userId: scope.userId,
      kind: 'expense',
      title: 'Rule',
      amountMinor,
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

beforeAll(async () => {
  await setupTestDb()
  // Tripwire (ADR-0013): the substituted connection must sit in the test DB.
  const guard = await db.execute(sql`select current_database() as db`)
  expect((guard.rows[0] as { db?: string } | undefined)?.db).toBe(
    'expense_tracker_test',
  )
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('insights-edge-a@example.test', 'Edge A')
  userB = await insertUser('insights-edge-b@example.test', 'Edge B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
})

/* --------------------------------------------------------------------- *
 * ADR-0005: nothing is ever summed across currencies
 * --------------------------------------------------------------------- */
describe('multi-currency read models (AC7.2, AC7.3, ADR-0005)', () => {
  /** July: INR income 50,000 / expenses food 1,000 + transport 2,000;
   *  June: INR income 40,000 / expense food 500. USD direct rows: July
   *  income $100 / expense $25; June expense $10. */
  async function seedTwoCurrencies(): Promise<string> {
    const food = await category(scopeA, 'Food', 'expense')
    const transport = await category(scopeA, 'Transport', 'expense')
    const salary = await category(scopeA, 'Salary', 'income')
    await addTxn(scopeA, salary, {
      kind: 'income',
      amount: '50,000',
      date: '2026-07-05',
    })
    await addTxn(scopeA, salary, {
      kind: 'income',
      amount: '40,000',
      date: '2026-06-05',
    })
    await addTxn(scopeA, food, { amount: '1,000', date: '2026-07-02' })
    await addTxn(scopeA, transport, { amount: '2,000', date: '2026-07-08' })
    await addTxn(scopeA, food, { amount: '500', date: '2026-06-10' })
    await rawTxn(userA, salary, {
      kind: 'income',
      amountMinor: 10_000,
      currency: 'USD',
      date: '2026-07-06',
    })
    await rawTxn(userA, food, {
      amountMinor: 2_500,
      currency: 'USD',
      date: '2026-07-03',
    })
    await rawTxn(userA, food, {
      amountMinor: 1_000,
      currency: 'USD',
      date: '2026-06-11',
    })
    return food
  }

  test('KPIs, deltas, series, split and slices all stay per currency', async () => {
    await seedTwoCurrencies()
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })

    expect(view.kpis.income).toEqual([
      { currency: 'INR', amountMinor: 5_000_000 },
      { currency: 'USD', amountMinor: 10_000 },
    ])
    expect(view.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 300_000 },
      { currency: 'USD', amountMinor: 2_500 },
    ])
    // Savings per currency: 4,700,000 INR paise and $75.00 — never one number.
    expect(view.kpis.savings).toEqual([
      { currency: 'INR', amountMinor: 4_700_000 },
      { currency: 'USD', amountMinor: 7_500 },
    ])
    expect(view.kpis.savingsRate).toEqual([
      { currency: 'INR', rate: 0.94 },
      { currency: 'USD', rate: 0.75 },
    ])

    // Deltas compare like with like: INR +250,000 (+5×), USD +1,500 (+1.5×).
    expect(view.deltas.expenses).toEqual([
      { currency: 'INR', amountMinor: 250_000, percent: 5 },
      { currency: 'USD', amountMinor: 1_500, percent: 1.5 },
    ])
    expect(view.deltas.income).toEqual([
      { currency: 'INR', amountMinor: 1_000_000, percent: 0.25 },
      { currency: 'USD', amountMinor: 10_000, percent: null }, // no June USD income
    ])

    // The series carries both currencies side by side in each bucket.
    expect(view.series.months[10]).toEqual({
      month: PREVIOUS,
      income: [{ currency: 'INR', amountMinor: 4_000_000 }],
      expenses: [
        { currency: 'INR', amountMinor: 50_000 },
        { currency: 'USD', amountMinor: 1_000 },
      ],
    })
    expect(view.series.months[11]).toEqual({
      month: MONTH,
      income: [
        { currency: 'INR', amountMinor: 5_000_000 },
        { currency: 'USD', amountMinor: 10_000 },
      ],
      expenses: [
        { currency: 'INR', amountMinor: 300_000 },
        { currency: 'USD', amountMinor: 2_500 },
      ],
    })

    // All manual rows here are variable, split per currency.
    expect(view.fixedVsVariable).toEqual({
      fixed: [],
      variable: [
        { currency: 'INR', amountMinor: 300_000 },
        { currency: 'USD', amountMinor: 2_500 },
      ],
    })

    // Slices rank within their own currency only: INR transport > INR food,
    // and the $25 food expense is its own slice.
    expect(
      view.categories.slices.map((slice) => [
        slice.currency,
        slice.categoryName,
        slice.amountMinor,
      ]),
    ).toEqual([
      ['INR', 'Transport', 200_000],
      ['INR', 'Food', 100_000],
      ['USD', 'Food', 2_500],
    ])
    expect(view.categories.totals).toEqual(view.kpis.expenses)
  })

  test('insight rules compare within a currency only (the ₹500 leg is minor-unit absolute)', async () => {
    const food = await seedTwoCurrencies()
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    // INR food spiked (500 → 1,000 = +₹500, +100%); the USD food expense
    // grew +1,500 minor units ($15) — below the ₹500 leg, which is NOT
    // currency-converted (iteration 1 is INR-only; documented behaviour).
    expect(insights.cards.map((card) => card.id)).toEqual([
      `category-spike:${food}:INR`,
    ])
  })
})

/* --------------------------------------------------------------------- *
 * AC7.3: series windows across year ends and leap February
 * --------------------------------------------------------------------- */
describe('series windows: year boundary and leap February (AC7.3)', () => {
  test("month '2024-04' spans 2023-05…2024-04: leap day in, March 1st out", async () => {
    const food = await category(scopeA, 'Food', 'expense')
    await addTxn(scopeA, food, { amount: '50', date: '2023-05-31' }) // first bucket
    await addTxn(scopeA, food, { amount: '100', date: '2024-02-29' }) // leap DAY
    await addTxn(scopeA, food, { amount: '200', date: '2024-03-01' }) // next bucket
    await addTxn(scopeA, food, { amount: '999', date: '2024-05-02' }) // outside window

    const view = await dashboardMonth(scopeA, {
      month: '2024-04',
      today: TODAY,
    })
    const labels = view.series.months.map((entry) => entry.month)
    expect(labels).toHaveLength(12)
    expect(labels[0]).toBe('2023-05')
    expect(labels[9]).toBe('2024-02')
    expect(labels[11]).toBe('2024-04')
    // SQL to_char bucketing puts the leap day in February, not March.
    expect(view.series.months[9]).toEqual({
      month: '2024-02',
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 10_000 }],
    })
    expect(view.series.months[10]).toEqual({
      month: '2024-03',
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 20_000 }],
    })
    // A row one month after the window end never leaks into KPIs or series.
    expect(view.kpis.expenses).toEqual([])
    expect(view.series.months[11]).toEqual({
      month: '2024-04',
      income: [],
      expenses: [],
    })
  })

  test('the month boundary is half-open: 2026-06-30 vs 2026-07-01', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    await addTxn(scopeA, food, { amount: '700', date: '2026-06-30' })
    await addTxn(scopeA, food, { amount: '300', date: '2026-07-01' })
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 30_000 },
    ])
    expect(view.series.months[10]).toEqual({
      month: PREVIOUS,
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 70_000 }],
    })
    expect(view.series.months[11]).toEqual({
      month: MONTH,
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 30_000 }],
    })
  })
})

/* --------------------------------------------------------------------- *
 * AC7.4: soft-deleted excluded EVERYWHERE, generated included
 * --------------------------------------------------------------------- */
describe('soft-deleted rows and recurring-generated rows (AC7.4)', () => {
  test('a soft-deleted PRIOR stops counting toward the z-score baseline', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    // Five ₹100 June priors — then the fifth one goes to the trash.
    let trashedId = ''
    for (let day = 1; day <= 5; day++) {
      const txn = await addTxn(scopeA, food, {
        amount: '100',
        date: `2026-06-${String(day).padStart(2, '0')}`,
      })
      if (day === 5) trashedId = txn.id
    }
    await softDeleteTransaction(scopeA, { id: trashedId }, NOW)
    await addTxn(scopeA, food, { amount: '10,000', date: '2026-07-25' })

    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    // priorCount is now 4 < 5, so NO large-transaction card may fire — the
    // spike (₹400 → ₹10,000) still does.
    expect(insights.cards.map((card) => card.id)).toEqual([
      `category-spike:${food}:INR`,
    ])
  })

  test('generated rows appear in KPIs/series/slices; a deleted row leaves its series bucket', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    const rentCat = await category(scopeA, 'Rent', 'expense', true)
    // Monthly ₹1,000 rule from 2026-05-01 → posts 05-01, 06-01, 07-01.
    await monthlyRule(scopeA, rentCat, 100_000, '2026-05-01')
    const created = await materializeForUser(scopeA, NOW)
    expect(created.transactionsCreated).toBe(3)
    // A manual ₹700 May expense that is soft-deleted must vanish from the
    // 2026-05 series bucket while the generated May post stays.
    const trashed = await addTxn(scopeA, food, {
      amount: '700',
      date: '2026-05-12',
    })
    await softDeleteTransaction(scopeA, { id: trashed.id }, NOW)
    await addTxn(scopeA, food, { amount: '200', date: '2026-07-03' })

    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    // July: generated ₹1,000 + manual ₹200.
    expect(view.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 120_000 },
    ])
    expect(view.series.months[9]).toEqual({
      month: '2026-05',
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 100_000 }], // generated only
    })
    expect(view.series.months[10]).toEqual({
      month: PREVIOUS,
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 100_000 }],
    })
    expect(view.series.months[11]).toEqual({
      month: MONTH,
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 120_000 }],
    })
    // Slices: the generated rent row counts (1 txn, ₹1,000); the trashed
    // ₹700 food row is gone.
    expect(view.categories.slices).toEqual([
      expect.objectContaining({
        categoryId: rentCat,
        amountMinor: 100_000,
        transactionCount: 1,
      }),
      expect.objectContaining({ categoryId: food, amountMinor: 20_000 }),
    ])
    // Deltas vs June: +₹200 on ₹1,000 = +20%.
    expect(view.deltas.expenses).toEqual([
      { currency: 'INR', amountMinor: 20_000, percent: 0.2 },
    ])
    // Rules: rent June ₹1,000 → July ₹1,000 (no spike), 2 priors (no z-card),
    // flat slope, no income (no savings rate) → no cards at all.
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards).toEqual([])
  })
})

/* --------------------------------------------------------------------- *
 * §8 fixed/variable: each classification path alone and both together
 * --------------------------------------------------------------------- */
describe('fixed vs variable classification paths (AC7.3)', () => {
  test('is_fixed category OR recurring rule — alone and both, never doubled; income never classified', async () => {
    const food = await category(scopeA, 'Food', 'expense') // NOT fixed
    const rentCat = await category(scopeA, 'Rent', 'expense', true) // is_fixed
    const salary = await category(scopeA, 'Salary', 'income')
    await addTxn(scopeA, salary, {
      kind: 'income',
      amount: '50,000',
      date: '2026-07-05',
    })

    // Path BOTH: generated row in an is_fixed category (July 1st).
    await monthlyRule(scopeA, rentCat, 100_000, '2026-07-01')
    // Path category only: a manual ₹500 into the is_fixed category…
    await addTxn(scopeA, rentCat, { amount: '500', date: '2026-07-20' })
    // …and a ₹900 manual one that is soft-deleted (must not count as fixed).
    const trashed = await addTxn(scopeA, rentCat, {
      amount: '900',
      date: '2026-07-15',
    })
    await softDeleteTransaction(scopeA, { id: trashed.id }, NOW)
    // Path rule only: a generated ₹2,000 row in the NON-fixed food category.
    await monthlyRule(scopeA, food, 200_000, '2026-07-01')
    // Variable: a manual ₹300 food row.
    await addTxn(scopeA, food, { amount: '300', date: '2026-07-09' })

    const created = await materializeForUser(scopeA, NOW)
    expect(created.transactionsCreated).toBe(2)

    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    // Expenses: 100,000 + 50,000 + 200,000 + 30,000 = ₹3,800 (the ₹900 is trash).
    expect(view.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 380_000 },
    ])
    // Fixed = generated rent 1,000 (both paths, counted ONCE) + manual rent
    // 500 (category path) + generated food 2,000 (rule path) = ₹3,500.
    expect(view.fixedVsVariable.fixed).toEqual([
      { currency: 'INR', amountMinor: 350_000 },
    ])
    expect(view.fixedVsVariable.variable).toEqual([
      { currency: 'INR', amountMinor: 30_000 },
    ])
    // fixed + variable == expenses exactly — the ₹50,000 income is in NEITHER.
    expect(
      (view.fixedVsVariable.fixed[0]?.amountMinor ?? 0) +
        (view.fixedVsVariable.variable[0]?.amountMinor ?? 0),
    ).toBe(view.kpis.expenses[0]?.amountMinor)
    // A category mixing generated (fixed) and manual (variable) expenses
    // must yield ONE slice with the combined total — the category aggregate
    // must not group by the fixed flag (review must-fix: split rows would
    // duplicate the pie slice and the spike/slope baselines).
    const foodSlices = view.categories.slices.filter(
      (slice) => slice.categoryId === food,
    )
    expect(foodSlices).toHaveLength(1)
    expect(foodSlices[0]).toMatchObject({
      categoryName: 'Food',
      currency: 'INR',
      amountMinor: 230_000, // generated ₹2,000 + manual ₹300
      transactionCount: 2,
    })
    // Rules over this fixture: no baselines exist (all July) → no cards.
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards).toEqual([])
  })
})

/* --------------------------------------------------------------------- *
 * AC7.3: top-8 + Other bucketing edges
 * --------------------------------------------------------------------- */
describe('spending-by-category bucketing edges (AC7.3)', () => {
  test('exactly eight categories fill the slices with no Other bucket', async () => {
    // ₹1,000, ₹900 … ₹300 → total ₹5,200; every category gets a slice.
    const amounts = Array.from({ length: 8 }, (_, index) => 1_000 - index * 100)
    for (const [index, amount] of amounts.entries()) {
      const cat = await category(scopeA, `Eight ${index + 1}`, 'expense')
      await addTxn(scopeA, cat, { amount: String(amount), date: '2026-07-08' })
    }
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.categories.slices).toHaveLength(8)
    expect(view.categories.slices[7]).toMatchObject({ amountMinor: 30_000 })
    expect(view.categories.other).toEqual([])
    expect(view.categories.totals).toEqual([
      { currency: 'INR', amountMinor: 520_000 },
    ])
  })

  test('a tie at the 8th/9th boundary is broken by categoryId; the loser lands in Other', async () => {
    // Seven distinct big categories (₹8,000 … ₹2,000) and TWO tied ₹1,000
    // ones straddling the 8th/9th rank.
    const tied: string[] = []
    for (const [index, amount] of [
      800, 700, 600, 500, 400, 300, 200,
    ].entries()) {
      const cat = await category(scopeA, `Big ${index + 1}`, 'expense')
      await addTxn(scopeA, cat, {
        amount: String(amount * 10),
        date: '2026-07-08',
      })
    }
    for (const name of ['Tie Early', 'Tie Late']) {
      const cat = await category(scopeA, name, 'expense')
      tied.push(cat)
      await addTxn(scopeA, cat, { amount: '1,000', date: '2026-07-09' })
    }
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.categories.slices).toHaveLength(8)
    // The SQL rows are ranked by total desc, ties by categoryId asc — the
    // lexicographically smaller id MUST take the 8th slice.
    const [smallerId] = [...tied].sort()
    expect(view.categories.slices[7]?.categoryId).toBe(smallerId)
    expect(view.categories.slices[7]?.amountMinor).toBe(100_000)
    // Other is the exact integer remainder: grand ₹37,000 − top-8 ₹36,000
    // = ₹1,000 — the tied loser and nothing else.
    expect(view.categories.other).toEqual([
      { currency: 'INR', amountMinor: 100_000 },
    ])
  })

  test('income categories never leak into the expense slices or totals', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    const salary = await category(scopeA, 'Salary', 'income')
    await addTxn(scopeA, food, { amount: '1,000', date: '2026-07-02' })
    await addTxn(scopeA, salary, {
      kind: 'income',
      amount: '50,000',
      date: '2026-07-05',
    })
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.categories.slices).toHaveLength(1)
    expect(view.categories.slices[0]).toMatchObject({
      categoryId: food,
      amountMinor: 100_000,
    })
    // Totals are the EXPENSE totals — the ₹50,000 income appears nowhere.
    expect(view.categories.totals).toEqual([
      { currency: 'INR', amountMinor: 100_000 },
    ])
  })
})

/* --------------------------------------------------------------------- *
 * AC7.2: savings-rate shapes with zero and negative income
 * --------------------------------------------------------------------- */
describe('savings-rate edge shapes (AC7.2)', () => {
  test('a zero-income month: savings negative, rate null (no division by zero)', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    await addTxn(scopeA, food, { amount: '3,000', date: '2026-07-02' })
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.kpis.income).toEqual([])
    expect(view.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 300_000 },
    ])
    expect(view.kpis.savings).toEqual([
      { currency: 'INR', amountMinor: -300_000 },
    ])
    expect(view.kpis.savingsRate).toEqual([{ currency: 'INR', rate: null }])
  })

  test('income below expenses: negative savings AND a negative rate', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    const salary = await category(scopeA, 'Salary', 'income')
    await addTxn(scopeA, salary, {
      kind: 'income',
      amount: '10,000',
      date: '2026-07-05',
    })
    await addTxn(scopeA, food, { amount: '25,000', date: '2026-07-06' })
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.kpis.savings).toEqual([
      { currency: 'INR', amountMinor: -1_500_000 },
    ])
    expect(view.kpis.savingsRate).toEqual([{ currency: 'INR', rate: -1.5 }])
  })

  test('a zero-income month can never fire the savings-drop card', async () => {
    const salary = await category(scopeA, 'Salary', 'income')
    const oldCat = await category(scopeA, 'Old Cat', 'expense')
    const food = await category(scopeA, 'Food', 'expense')
    // May + June: 50% savings rate in a different expense category.
    for (const month of ['2026-05', PREVIOUS]) {
      await addTxn(scopeA, salary, {
        kind: 'income',
        amount: '2,000',
        date: `${month}-05`,
      })
      await addTxn(scopeA, oldCat, { amount: '1,000', date: `${month}-06` })
    }
    // July: spend in a NEW category, no income at all.
    await addTxn(scopeA, food, { amount: '1,000', date: '2026-07-02' })
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    // No income → no rate → no drop card; no baselines → no other cards.
    expect(insights.cards).toEqual([])
  })
})

/* --------------------------------------------------------------------- *
 * AC7.5: z-score rule — lookback window and stats isolation
 * --------------------------------------------------------------------- */
describe('z-score rule windows and isolation (AC7.5)', () => {
  /** `extra` priors land at the exact lookback edge or just outside it. */
  async function seedPriors(
    edgeDate: string,
  ): Promise<{ food: string; big: string }> {
    const food = await category(scopeA, 'Food', 'expense')
    for (let day = 1; day <= 4; day++) {
      await addTxn(scopeA, food, {
        amount: '100',
        date: `2026-06-${String(day).padStart(2, '0')}`,
      })
    }
    await addTxn(scopeA, food, { amount: '100', date: edgeDate })
    const big = await addTxn(scopeA, food, {
      amount: '10,000',
      date: '2026-07-25',
    })
    return { food, big: big.id }
  }

  test('the 5th prior at month−6 (2026-01-01) is IN the lookback → fires', async () => {
    const { food, big } = await seedPriors('2026-01-01')
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards.map((card) => card.id)).toEqual([
      `category-spike:${food}:INR`, // ₹400 → ₹10,000 also spikes
      `large-transaction:${big}`,
    ])
  })

  test('the 5th prior at month−7 (2025-12-31) is OUT → priorCount 4, no card', async () => {
    const { food } = await seedPriors('2025-12-31')
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards.map((card) => card.id)).toEqual([
      `category-spike:${food}:INR`,
    ])
  })

  test('another user’s priors never count into a user’s stats', async () => {
    // A: 4 priors (not enough on its own). B: 5 priors + its own big row.
    // If the stats aggregate leaked across users, A would see 9 priors and
    // fire — it must not.
    const foodA = await category(scopeA, 'Food', 'expense')
    const foodB = await category(scopeB, 'Food', 'expense') // same name, other owner
    for (let day = 1; day <= 4; day++) {
      await addTxn(scopeA, foodA, {
        amount: '100',
        date: `2026-06-${String(day).padStart(2, '0')}`,
      })
    }
    for (let day = 1; day <= 5; day++) {
      await addTxn(scopeB, foodB, {
        amount: '100',
        date: `2026-06-${String(day).padStart(2, '0')}`,
      })
    }
    const bigA = await addTxn(scopeA, foodA, {
      amount: '10,000',
      date: '2026-07-25',
    })
    const bigB = await addTxn(scopeB, foodB, {
      amount: '10,000',
      date: '2026-07-25',
    })

    const insightsA = await monthInsights(scopeA, {
      month: MONTH,
      today: TODAY,
    })
    expect(insightsA.cards.map((card) => card.id)).toEqual([
      `category-spike:${foodA}:INR`,
    ])
    const insightsB = await monthInsights(scopeB, {
      month: MONTH,
      today: TODAY,
    })
    expect(insightsB.cards.map((card) => card.id)).toEqual([
      `category-spike:${foodB}:INR`,
      `large-transaction:${bigB.id}`,
    ])
    expect(bigA.id).toBeTruthy()
  })

  test('a foreign-currency expense has no same-currency baseline → no z-card', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    for (let day = 1; day <= 5; day++) {
      await addTxn(scopeA, food, {
        amount: '100',
        date: `2026-06-${String(day).padStart(2, '0')}`,
      })
    }
    // A $100 expense in a category whose history is INR-only.
    await rawTxn(userA, food, {
      amountMinor: 10_000,
      currency: 'USD',
      date: '2026-07-25',
    })
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards).toEqual([])
  })

  test('z = 3.0003 through SQL float8 stats fires; z = 2.9955 one paise lower does not', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    // Priors ₹100 ×4 + ₹105 → mean 10,100, stddev_samp ≈ 223.6068 → 3σ boundary
    // at 10,770.82 paise. ₹107.71 (10,771) sits above; ₹107.70 below.
    const priors = [10_000, 10_000, 10_000, 10_000, 10_500]
    for (const [index, amountMinor] of priors.entries()) {
      await rawTxn(userA, food, {
        amountMinor,
        date: `2026-06-${String(index + 1).padStart(2, '0')}`,
      })
    }
    const fires = await rawTxn(userA, food, {
      amountMinor: 10_771,
      date: '2026-07-25',
    })
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards.map((card) => card.id)).toEqual([
      `large-transaction:${fires}`,
    ])
  })

  test('one paise below the 3σ boundary produces no card', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    const priors = [10_000, 10_000, 10_000, 10_000, 10_500]
    for (const [index, amountMinor] of priors.entries()) {
      await rawTxn(userA, food, {
        amountMinor,
        date: `2026-06-${String(index + 1).padStart(2, '0')}`,
      })
    }
    await rawTxn(userA, food, { amountMinor: 10_770, date: '2026-07-25' })
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards).toEqual([])
  })
})

/* --------------------------------------------------------------------- *
 * AC7.5: spike boundary through SQL-GROUPED sums
 * --------------------------------------------------------------------- */
describe('category-spike boundary through SQL sums (AC7.5)', () => {
  /** June food split into three paise rows summing exactly ₹2,500.00. */
  async function seedPaiseJune(food: string): Promise<void> {
    for (const amountMinor of [83_334, 83_333, 83_333]) {
      await rawTxn(userA, food, { amountMinor, date: '2026-06-10' })
    }
  }

  test('multi-row paise sums hitting exactly +20% AND +₹500 fire', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    await seedPaiseJune(food) // ₹2,500.00
    for (const amountMinor of [150_000, 150_000]) {
      await rawTxn(userA, food, { amountMinor, date: '2026-07-10' })
    }
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards.map((card) => card.id)).toEqual([
      `category-spike:${food}:INR`,
    ])
  })

  test('one paise below the aggregate boundary does not fire', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    await seedPaiseJune(food) // ₹2,500.00
    for (const amountMinor of [150_000, 149_999]) {
      await rawTxn(userA, food, { amountMinor, date: '2026-07-10' })
    }
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards).toEqual([])
  })

  test('crore-scale paise stay exact: ₹5cr → ₹6cr fires, ₹1 less does not', async () => {
    const firesCat = await category(scopeA, 'Crore Yes', 'expense')
    const noCat = await category(scopeA, 'Crore No', 'expense')
    for (const cat of [firesCat, noCat]) {
      await rawTxn(userA, cat, {
        amountMinor: 5_000_000_000_000, // ₹5 crore
        date: '2026-06-10',
      })
    }
    await rawTxn(userA, firesCat, {
      amountMinor: 6_000_000_000_000, // Δ ₹1 crore: Δ×5 == previous → fires
      date: '2026-07-10',
    })
    await rawTxn(userA, noCat, {
      amountMinor: 5_999_999_999_999, // Δ×5 = 4_999_999_999_995 < previous
      date: '2026-07-10',
    })
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards.map((card) => card.id)).toEqual([
      `category-spike:${firesCat}:INR`,
    ])
  })
})

/* --------------------------------------------------------------------- *
 * AC7.5: fastest-growing — window discipline through SQL rows
 * --------------------------------------------------------------------- */
describe('fastest-growing window edges (AC7.5)', () => {
  test('single-month data, a flat series and a sub-threshold rise: no card', async () => {
    const single = await category(scopeA, 'Single', 'expense')
    const flat = await category(scopeA, 'Flat', 'expense')
    const slow = await category(scopeA, 'Slow', 'expense')
    await addTxn(scopeA, single, { amount: '3,000', date: '2026-07-08' })
    for (const month of ['2026-05', PREVIOUS, MONTH]) {
      await addTxn(scopeA, flat, { amount: '1,000', date: `${month}-08` })
    }
    for (const [index, amount] of ['1,000', '1,500', '1,999.99'].entries()) {
      await addTxn(scopeA, slow, {
        amount,
        date: `${['2026-05', PREVIOUS, MONTH][index]}-08`,
      })
    }
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards).toEqual([])
  })

  test('a ₹500+/month rise over m−2…m fires, and an m−3 row is ignored', async () => {
    const grow = await category(scopeA, 'Grower', 'expense')
    await addTxn(scopeA, grow, { amount: '9,999', date: '2026-04-08' }) // m−3: outside
    // m−2 ₹5,000 (two rows), m−1 ₹6,000, m ₹7,000: last − first = ₹2,000 →
    // slope ₹1,000/month. The spike rule stays quiet: Δ ₹1,000 with a
    // ₹6,000 baseline is +16.7% (below 20%).
    await addTxn(scopeA, grow, { amount: '3,000', date: '2026-05-08' })
    await addTxn(scopeA, grow, { amount: '2,000', date: '2026-05-18' })
    await addTxn(scopeA, grow, { amount: '6,000', date: `${PREVIOUS}-08` })
    await addTxn(scopeA, grow, { amount: '7,000', date: `${MONTH}-08` })

    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    expect(insights.cards.map((card) => card.id)).toEqual([
      'fastest-growing-categories',
    ])
    expect(insights.cards[0]?.body).toContain('Grower')
  })
})

/* --------------------------------------------------------------------- *
 * Month parameter validation and empty-but-valid shapes
 * --------------------------------------------------------------------- */
describe('month parameter validation and empty shapes', () => {
  test('a FUTURE month returns an empty-but-valid payload (12 buckets ending there)', async () => {
    const view = await dashboardMonth(scopeA, {
      month: '2027-01',
      today: TODAY,
    })
    expect(view.month).toBe('2027-01')
    expect(view.kpis).toEqual({
      income: [],
      expenses: [],
      savings: [],
      savingsRate: [],
    })
    const labels = view.series.months.map((entry) => entry.month)
    expect(labels).toHaveLength(12)
    expect(labels[0]).toBe('2026-02')
    expect(labels[11]).toBe('2027-01')
    const insights = await monthInsights(scopeA, {
      month: '2027-01',
      today: TODAY,
    })
    expect(insights.cards).toEqual([])
  })

  test('a far-past month is equally empty but valid (2019-02 … 2020-01)', async () => {
    const view = await dashboardMonth(scopeA, {
      month: '2020-01',
      today: TODAY,
    })
    const labels = view.series.months.map((entry) => entry.month)
    expect(labels).toEqual([
      '2019-02',
      '2019-03',
      '2019-04',
      '2019-05',
      '2019-06',
      '2019-07',
      '2019-08',
      '2019-09',
      '2019-10',
      '2019-11',
      '2019-12',
      '2020-01',
    ])
    expect(view.kpis.expenses).toEqual([])
    expect(view.fixedVsVariable.fixed).toEqual([])
    expect(view.categories.slices).toEqual([])
  })

  test('rejects every malformed month with a VALIDATION AppError', async () => {
    for (const badMonth of [
      '2026-00',
      '2026-1',
      '2026-01 ',
      '202601',
      '2026-01-',
      '',
      '0000-00',
      '2026-14',
    ]) {
      const error = await appErrorOf(
        dashboardMonth(scopeA, { month: badMonth, today: TODAY }),
      )
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    }
  })

  test('validates `today` too: missing, impossible day and wrong shape all reject', async () => {
    for (const badToday of [
      undefined,
      '2026-02-30', // not a real calendar day
      '15-07-2026',
      123,
    ]) {
      const error = await appErrorOf(
        dashboardMonth(scopeA, { month: MONTH, today: badToday }),
      )
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    }
  })

  test('unknown keys are rejected (strictObject contract)', async () => {
    const error = await appErrorOf(
      dashboardMonth(scopeA, {
        month: MONTH,
        today: TODAY,
        extra: 'nope',
      }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
  })
})

/* --------------------------------------------------------------------- *
 * BACKLOG #40: the z-score rule's month-expense subjects are capped at
 * 500 rows, largest first — a pathological month must still score its
 * biggest (most unusual) rows, and the SQL aggregates must never notice
 * the cap at all.
 * --------------------------------------------------------------------- */
describe('month expense cap: 500 largest-first subjects (BACKLOG #40)', () => {
  test('505 July expenses: the ₹500 outlier fires and the aggregates count all 505 rows', async () => {
    const food = await category(scopeA, 'Food', 'expense')
    // Six ₹100 priors inside the lookback (2026-01…2026-06) — identical
    // amounts, so stddev is 0 and any larger July amount fires.
    for (let index = 1; index <= 6; index++) {
      await rawTxn(userA, food, {
        amountMinor: 10_000,
        date: `2026-0${index}-10`,
      })
    }
    // 505 July rows in one bulk insert: 504 fillers of ₹100 + ONE ₹500
    // outlier. The cap (LIMIT 500, ORDER BY amount DESC) keeps the outlier
    // only when truncation really is largest-first; a smallest-first cap
    // would cut it and the card would silently vanish.
    const fillerCount = 504
    await db.insert(transactionsTable).values([
      ...Array.from({ length: fillerCount }, (_, index) => ({
        id: crypto.randomUUID(),
        userId: userA,
        kind: 'expense' as const,
        amountMinor: 10_000,
        currency: 'INR',
        date: `2026-07-${String((index % 28) + 1).padStart(2, '0')}`,
        categoryId: food,
        createdAt: NOW,
        updatedAt: NOW,
      })),
      {
        id: crypto.randomUUID(),
        userId: userA,
        kind: 'expense' as const,
        amountMinor: 50_000, // ₹500.00 — the month's largest row
        currency: 'INR',
        date: '2026-07-25',
        categoryId: food,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ])

    // Aggregates are SQL-side and ignore the cap: all 505 rows count.
    const view = await dashboardMonth(scopeA, { month: MONTH, today: TODAY })
    expect(view.categories.slices).toHaveLength(1)
    expect(view.categories.slices[0]).toMatchObject({
      categoryId: food,
      amountMinor: 504 * 10_000 + 50_000, // 50,90,000 paise = ₹50,900.00
      transactionCount: 505,
    })

    // The rule still fires for the outlier — and for nothing else (the
    // fillers sit AT the category mean, deviation ≤ 0 is never "large").
    const insights = await monthInsights(scopeA, { month: MONTH, today: TODAY })
    const zCards = insights.cards.filter((card) =>
      card.id.startsWith('large-transaction:'),
    )
    expect(zCards).toHaveLength(1)
    expect(zCards[0]?.body).toContain('₹500.00')
  })
})
