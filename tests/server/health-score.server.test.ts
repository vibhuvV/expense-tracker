/**
 * Health-score assembly against a real PostgreSQL (task 8.4, AC16.1–
 * AC16.3, Architecture §8): the assembler must turn existing read models
 * into the pure scorer's input and score a hand-computed fixture exactly.
 *
 * Proven here:
 * - known monthlies → every component full, total 90 (savings 40,
 *   budgets 10, fixed 15, subscriptions 10, momentum 15);
 * - frequency conversions of seeded rules surface in the DTO (weekly,
 *   monthly, quarterly, yearly summed into one monthly-equivalent cost);
 * - rules that generate nothing (paused / cancelled / income-kind /
 *   past-end) never count;
 * - a fresh user scores EXACTLY 50 under the uniform neutrality rule;
 * - a partial window is neutral with the explicit missing-months count;
 * - INR-only: a USD row changes nothing (BACKLOG #36/#42 stance);
 * - two-user isolation: each score reflects only its own user's rows.
 *
 * `today` is injected — no clock mocking (ADR-0006). NOW is
 * 2026-07-15T10:30Z → the IST day is 2026-07-15, the score month is
 * 2026-07 and the rate window is 2026-01 … 2026-06.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { eq } from 'drizzle-orm'
import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import {
  recurringRules,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import { createCategory } from '../../src/features/categories/server/service'
import { createTransaction } from '../../src/features/transactions/server/service'
import { setBudget } from '../../src/features/budgets/server/service'
import {
  createAccount,
  upsertSnapshots,
} from '../../src/features/net-worth/server/service'
import { healthScore } from '../../src/features/health-score/server/queries'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')
const TODAY = '2026-07-15'
const MONTH = '2026-07'
const WINDOW = [
  '2026-01',
  '2026-02',
  '2026-03',
  '2026-04',
  '2026-05',
  '2026-06',
]

async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

let userA = ''
let userB = ''
let userC = ''
let scopeA: Scope
let scopeB: Scope
let scopeC: Scope
let salary = ''
let groceries = ''
let rent = ''

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('health-a@example.test', 'User A')
  userB = await insertUser('health-b@example.test', 'User B')
  userC = await insertUser('health-c@example.test', 'User C')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  scopeC = { userId: userC }
  salary = await createCategory(
    scopeA,
    { name: 'Salary', kind: 'income', color: '#3b82f6', icon: 'tag' },
    NOW,
  ).then((category) => category.id)
  groceries = await createCategory(
    scopeA,
    { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
    NOW,
  ).then((category) => category.id)
  rent = await createCategory(
    scopeA,
    {
      name: 'Rent',
      kind: 'expense',
      color: '#3b82f6',
      icon: 'tag',
      isFixed: true,
    },
    NOW,
  ).then((category) => category.id)
})

async function addTxn(
  scope: Scope,
  categoryId: string,
  overrides: Record<string, unknown> = {},
) {
  return createTransaction(
    scope,
    {
      kind: 'expense',
      amount: '1,000',
      date: MONTH + '-10',
      categoryId,
      ...overrides,
    },
    NOW,
  )
}

/** One recurring rule, inserted directly (the insights fixture pattern). */
async function rule(
  scope: Scope,
  categoryId: string,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await db.insert(recurringRules).values({
    id: crypto.randomUUID(),
    userId: scope.userId,
    kind: 'expense',
    title: 'Sub',
    amountMinor: 100_000,
    currency: 'INR',
    categoryId,
    frequency: 'monthly',
    startDate: '2026-01-01',
    generateFromDate: '2026-01-01',
    status: 'active',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  })
}

/**
 * The full fixture for user A (hand-computed):
 * - window 2026-01…06: income ₹1,00,000 + expenses ₹40,000 each month →
 *   savings rate 60% ≥ 20% → 40;
 * - July: rent ₹30,000 (is_fixed → fixed cost = 30% of the ₹1,00,000
 *   average ≤ 50%) → 15; groceries ₹10,000;
 * - budgets: groceries ₹50,000 (spent ₹10,000 → ok), rent ₹20,000
 *   (spent ₹30,000 → over) → ok + over → 10;
 * - subscriptions: weekly ₹300 + monthly ₹1,000 + quarterly ₹3,000 +
 *   yearly ₹12,000 → ₹1,300 + ₹1,000 + ₹1,000 + ₹1,000 = ₹4,300/month =
 *   4.3% ≤ 10% → 10 (plus four non-counting rules, see seedRules);
 * - net worth: ₹10,000 (2026-01-31) → ₹11,000 (2026-07-14) = +10% ≥ +5%
 *   → 15.
 * TOTAL = 40 + 10 + 15 + 10 + 15 = 90.
 */
async function seedUserA(): Promise<void> {
  for (const month of WINDOW) {
    await addTxn(scopeA, salary, {
      kind: 'income',
      amount: '1,00,000',
      date: `${month}-02`,
    })
    await addTxn(scopeA, groceries, {
      amount: '40,000',
      date: `${month}-03`,
    })
  }
  await addTxn(scopeA, rent, { amount: '30,000', date: '2026-07-02' })
  await addTxn(scopeA, groceries, { amount: '10,000', date: '2026-07-03' })
  await setBudget(
    scopeA,
    { categoryId: groceries, amount: '50,000', month: MONTH },
    NOW,
  )
  await setBudget(
    scopeA,
    { categoryId: rent, amount: '20,000', month: MONTH },
    NOW,
  )
  await seedRules(scopeA, groceries)
  const account = await createAccount(
    scopeA,
    { name: 'Bank', type: 'asset', kind: 'bank' },
    NOW,
  )
  await upsertSnapshots(
    scopeA,
    {
      asOfDate: '2026-01-31',
      balances: [{ accountId: account.id, balance: '10,000' }],
    },
    NOW,
  )
  await upsertSnapshots(
    scopeA,
    {
      asOfDate: '2026-07-14',
      balances: [{ accountId: account.id, balance: '11,000' }],
    },
    NOW,
  )
  // A USD expense inside the window (direct insert — the service writes
  // the user's currency only). It must change NOTHING INR (BACKLOG #36).
  await db.insert(transactionsTable).values({
    id: crypto.randomUUID(),
    userId: userA,
    kind: 'expense',
    amountMinor: 100_000, // $1,000 — loud, to catch any cross-currency sum
    currency: 'USD',
    date: '2026-03-10',
    categoryId: groceries,
    createdAt: NOW,
    updatedAt: NOW,
  })
}

/**
 * Eight rules in total — only the first four count:
 * counting: weekly ₹300 → ₹1,300/mo, monthly ₹1,000 → ₹1,000/mo,
 * quarterly ₹3,000 → ₹1,000/mo, yearly ₹12,000 → ₹1,000/mo → ₹4,300/mo.
 * ignored: paused (₹99,999), cancelled (₹5,000), income-kind (₹1,23,456),
 * and an active monthly ₹5,000 whose end_date passed (2026-06-30) — it
 * generates nothing any more, so it must not inflate the load.
 */
async function seedRules(scope: Scope, categoryId: string): Promise<void> {
  await rule(scope, categoryId, {
    title: 'Weekly sub',
    amountMinor: 30_000,
    frequency: 'weekly',
  })
  await rule(scope, categoryId, {
    title: 'Monthly sub',
    amountMinor: 100_000,
    frequency: 'monthly',
  })
  await rule(scope, categoryId, {
    title: 'Quarterly sub',
    amountMinor: 300_000,
    frequency: 'quarterly',
  })
  await rule(scope, categoryId, {
    title: 'Yearly sub',
    amountMinor: 1_200_000,
    frequency: 'yearly',
  })
  await rule(scope, categoryId, {
    title: 'Paused sub',
    amountMinor: 9_999_900,
    status: 'paused',
    pausedOn: '2026-06-01',
  })
  await rule(scope, categoryId, {
    title: 'Cancelled sub',
    amountMinor: 5_000_000,
    status: 'cancelled',
    cancelledOn: '2026-06-01',
  })
  await rule(scope, categoryId, {
    title: 'Expired sub',
    amountMinor: 5_000_000,
    endDate: '2026-06-30',
  })
  await rule(scope, categoryId, {
    title: 'Income-kind rule',
    amountMinor: 12_345_600,
    kind: 'income',
  })
}

function componentById(
  result: Awaited<ReturnType<typeof healthScore>>,
  id: string,
) {
  const found = result.components.find((component) => component.id === id)
  if (!found) throw new Error(`component ${id} missing from the DTO`)
  return found
}

describe('healthScore: known fixture (AC16.1)', () => {
  test('every component scores full for a complete, healthy user', async () => {
    await seedUserA()
    const result = await healthScore(scopeA, { today: TODAY, now: NOW })
    expect(result.month).toBe(MONTH)
    expect(result.total).toBe(90)
    expect(result.components.map((component) => component.points)).toEqual([
      40, 10, 15, 10, 15,
    ])
    for (const component of result.components) {
      expect(component.neutral).toBe(false)
      expect(component.status).toBe('ok')
      expect(component.reason.length).toBeGreaterThan(0)
    }
    // The window's INR expense total: ₹40,000 × 6 — the USD row is absent.
    const savings = componentById(result, 'savings-rate')
    const expenses = savings.inputs.find((input) =>
      input.label.startsWith('Expenses,'),
    )
    expect(expenses?.value).toBe('₹2,40,000.00')
    // The current month never leaks into the window (July spend is large).
    expect(
      savings.inputs.find((input) => input.label === 'Savings rate')?.value,
    ).toBe('60.0%')
  })

  test('the DTO is self-describing: final inputs, not templates', async () => {
    await seedUserA()
    const result = await healthScore(scopeA, { today: TODAY, now: NOW })
    const fixed = componentById(result, 'fixed-cost-burden')
    expect(fixed.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Fixed costs this month',
          value: '₹30,000.00',
        }),
        expect.objectContaining({
          label: 'Average monthly income (6 months)',
          value: '₹1,00,000.00',
        }),
        expect.objectContaining({
          label: 'Fixed-cost share',
          value: '30.0%',
        }),
      ]),
    )
    const budgets = componentById(result, 'budget-discipline')
    expect(budgets.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Budgets on track', value: '1' }),
        expect.objectContaining({ label: 'Over budget', value: '1' }),
      ]),
    )
    const momentum = componentById(result, 'net-worth-momentum')
    expect(momentum.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Net worth 6 months ago (2026-01)',
          value: '₹10,000.00',
        }),
        expect.objectContaining({
          label: 'Net worth now',
          value: '₹11,000.00',
        }),
        expect.objectContaining({
          label: 'Change over six months',
          value: '+10.0%',
        }),
      ]),
    )
  })
})

describe('healthScore: subscription load conversions (BACKLOG #39)', () => {
  test('seeded rules convert to one monthly-equivalent cost', async () => {
    await seedUserA()
    const result = await healthScore(scopeA, { today: TODAY, now: NOW })
    const subscription = componentById(result, 'subscription-load')
    // ₹4,300 = weekly ₹300×52/12 + monthly ₹1,000 + quarterly ₹3,000/3 +
    // yearly ₹12,000/12. Only 4 of the 8 seeded rules count.
    expect(subscription.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Active subscriptions', value: '4' }),
        expect.objectContaining({
          label: 'Monthly-equivalent cost',
          value: '₹4,300.00',
        }),
        expect.objectContaining({
          label: 'Share of average income',
          value: '4.3%',
        }),
      ]),
    )
    expect(subscription.points).toBe(10)
  })
})

describe('healthScore: missing data (AC16.2)', () => {
  test('a fresh user scores exactly 50, everything neutral', async () => {
    const result = await healthScore(scopeB, { today: TODAY, now: NOW })
    expect(result.total).toBe(50) // 20 + 10 + 7.5 + 5 + 7.5, exactly
    for (const component of result.components) {
      expect(component.neutral).toBe(true)
      expect(component.status).toBe('neutral')
      expect(component.points).toBe(component.maxPoints / 2)
      expect(component.reason).toMatch(/Needs/)
    }
    const savings = componentById(result, 'savings-rate')
    expect(savings.inputs).toContainEqual(
      expect.objectContaining({ label: 'Months of data', value: '0 of 6' }),
    )
  })

  test('a partial window is neutral with the explicit missing count', async () => {
    // User C: two window months (May, June), one on-track July budget.
    const cSalary = await createCategory(
      scopeC,
      { name: 'Salary', kind: 'income', color: '#3b82f6', icon: 'tag' },
      NOW,
    ).then((category) => category.id)
    const cGroceries = await createCategory(
      scopeC,
      { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    ).then((category) => category.id)
    await addTxn(scopeC, cSalary, {
      kind: 'income',
      amount: '1,00,000',
      date: '2026-05-02',
    })
    await addTxn(scopeC, cGroceries, { amount: '40,000', date: '2026-05-03' })
    await addTxn(scopeC, cSalary, {
      kind: 'income',
      amount: '1,00,000',
      date: '2026-06-02',
    })
    await addTxn(scopeC, cGroceries, { amount: '40,000', date: '2026-06-03' })
    await addTxn(scopeC, cGroceries, { amount: '10,000', date: '2026-07-03' })
    await setBudget(
      scopeC,
      { categoryId: cGroceries, amount: '50,000', month: MONTH },
      NOW,
    )

    const result = await healthScore(scopeC, { today: TODAY, now: NOW })
    const savings = componentById(result, 'savings-rate')
    expect(savings.neutral).toBe(true)
    expect(savings.points).toBe(20)
    expect(savings.reason).toContain('Needs 4 more months of data')
    expect(savings.inputs).toContainEqual(
      expect.objectContaining({ label: 'Months of data', value: '2 of 6' }),
    )
    // Fixed-cost and subscription load share the gate; the budget
    // component IS scoreable (one ok budget → full 20).
    expect(componentById(result, 'fixed-cost-burden').neutral).toBe(true)
    expect(componentById(result, 'fixed-cost-burden').points).toBe(7.5)
    expect(componentById(result, 'subscription-load').neutral).toBe(true)
    expect(componentById(result, 'subscription-load').points).toBe(5)
    expect(componentById(result, 'budget-discipline')).toMatchObject({
      neutral: false,
      points: 20,
    })
    expect(result.total).toBe(20 + 20 + 7.5 + 5 + 7.5)
  })
})

describe('healthScore: two-user isolation (ADR-0004)', () => {
  test('each user’s score reflects only their own rows', async () => {
    await seedUserA()
    const before = await healthScore(scopeB, { today: TODAY, now: NOW })
    expect(before.total).toBe(50)

    // One income row for B (B's OWN category) changes only B — never A.
    const bSalary = await createCategory(
      scopeB,
      { name: 'Salary', kind: 'income', color: '#3b82f6', icon: 'tag' },
      NOW,
    ).then((category) => category.id)
    await addTxn(scopeB, bSalary, {
      kind: 'income',
      amount: '1,00,000',
      date: '2026-06-02',
    })
    const afterB = await healthScore(scopeB, { today: TODAY, now: NOW })
    expect(afterB.total).toBe(50) // still neutral: 1 of 6 months
    expect(componentById(afterB, 'savings-rate').inputs).toContainEqual(
      expect.objectContaining({ label: 'Months of data', value: '1 of 6' }),
    )

    const afterA = await healthScore(scopeA, { today: TODAY, now: NOW })
    expect(afterA.total).toBe(90)
    expect(componentById(afterA, 'savings-rate').inputs).not.toContainEqual(
      expect.objectContaining({ label: 'Months of data' }),
    )
    // And C's fresh scope never sees A's six months either.
    const afterC = await healthScore(scopeC, { today: TODAY, now: NOW })
    expect(afterC.total).toBe(50)
  })
})

test('contributions affect neither spending history, fixed costs nor subscription load', async () => {
  await db
    .update(users)
    .set({ investmentReporting: true, investmentReviewed: true })
    .where(eq(users.id, userA))
  await seedUserA()
  const input = { today: TODAY, now: NOW }
  const before = await healthScore(scopeA, input)
  const fund = await createCategory(
    scopeA,
    {
      name: 'Index fund',
      kind: 'expense',
      isFixed: true,
      isInvestment: true,
      color: '#3b82f6',
      icon: 'tag',
    },
    NOW,
  )
  await rule(scopeA, fund.id, { amountMinor: 5_000_000 })
  for (const month of [...WINDOW, MONTH]) {
    await addTxn(scopeA, fund.id, { amount: '50,000', date: month + '-04' })
  }
  expect(await healthScore(scopeA, input)).toEqual(before)
})
