/**
 * Calendar read model against a real PostgreSQL (owner-directed calendar
 * redesign, Architecture §8/§9): month totals = SQL sums of live
 * transactions + recurring projections; ledger-truth dedupe on today
 * (ADR-0007); end dates inclusive; inactive rules never project; per-
 * currency grouping; day-detail shape and ordering; two-user isolation.
 *
 * `today` is injected into every call — no clock mocking (ADR-0006). The
 * users' time_zone is the column default (Asia/Kolkata): TODAY is the IST
 * day of NOW, i.e. 2026-07-15.
 *
 * Connection-substitution seam (ADR-0013 amendment): the hoisted vi.mock
 * stays the FIRST statement so the repositories bind to this schema.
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
import { AppError } from '../../src/lib/errors'
import {
  calendarDay,
  calendarMonth,
} from '../../src/features/recurring/server/queries'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')
/** Same IST day as NOW, later instant: drives created_at ordering. */
const LATER_TODAY = new Date('2026-07-15T14:45:00.000Z')
const TODAY = '2026-07-15'

async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

/** Rule fixture with future occurrences; explicit overrides win. */
async function insertRule(
  scope: Scope,
  categoryId: string,
  overrides: Partial<typeof recurringRules.$inferInsert> = {},
): Promise<string> {
  const [row] = await db
    .insert(recurringRules)
    .values({
      id: crypto.randomUUID(),
      userId: scope.userId,
      kind: 'expense',
      title: 'Gym',
      amountMinor: 50_000, // ₹500.00 in paise (ADR-0005)
      currency: 'INR',
      categoryId,
      frequency: 'weekly',
      startDate: '2026-07-16',
      generateFromDate: '2026-07-16',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    })
    .returning({ id: recurringRules.id })
  if (!row) throw new Error('rule insert returned no row')
  return row.id
}

function createTxnFixture(
  scope: Scope,
  categoryId: string,
  overrides: Record<string, unknown> = {},
  at: Date = NOW,
) {
  return createTransaction(
    scope,
    {
      kind: 'expense',
      amount: '100',
      date: TODAY,
      categoryId,
      ...overrides,
    },
    at,
  )
}

/** Runs the promise and hands back the thrown AppError (must exist). */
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
let expenseA: string
let incomeA: string

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('calendar-a@example.test', 'User A')
  userB = await insertUser('calendar-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  expenseA = (
    await createCategory(
      scopeA,
      { name: 'Rent', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
  ).id
  incomeA = (
    await createCategory(
      scopeA,
      { name: 'Salary', kind: 'income', color: '#22c55e', icon: 'tag' },
      NOW,
    )
  ).id
})

describe('calendarMonth: totals', () => {
  test('SQL sums of live transactions + projections, hand-computed (ADR-0005)', async () => {
    // Projects 07-16, 07-23, 07-30 (all strictly after today).
    await insertRule(scopeA, expenseA, {
      title: 'Gym',
      amountMinor: 50_000,
      frequency: 'weekly',
      startDate: '2026-07-16',
      generateFromDate: '2026-07-16',
    })
    // A USD projection on 07-20: totals must stay per currency.
    await insertRule(scopeA, expenseA, {
      title: 'USD bill',
      amountMinor: 10_000,
      currency: 'USD',
      frequency: 'monthly',
      startDate: '2026-07-20',
      generateFromDate: '2026-07-20',
    })
    // Live transactions: today (income + expense), past, future-dated.
    await createTxnFixture(scopeA, expenseA, {
      amount: '100',
      date: TODAY,
    })
    await createTransaction(
      scopeA,
      {
        kind: 'income',
        amount: '1,000',
        date: TODAY,
        categoryId: incomeA,
      },
      NOW,
    )
    await createTxnFixture(scopeA, expenseA, {
      amount: '200.50',
      date: '2026-07-01',
    })
    await createTxnFixture(scopeA, expenseA, {
      amount: '75.25',
      date: '2026-07-20',
    })

    const view = await calendarMonth(scopeA, {
      month: '2026-07',
      today: TODAY,
    })
    expect(view.month).toBe('2026-07')
    // Only days with data appear, ascending; income/expense never mix and
    // currencies never sum across (INR before USD by code).
    expect(view.days).toEqual([
      {
        date: '2026-07-01',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 20_050 }],
      },
      {
        date: TODAY,
        income: [{ currency: 'INR', amountMinor: 100_000 }],
        expense: [{ currency: 'INR', amountMinor: 10_000 }],
      },
      {
        date: '2026-07-16',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 50_000 }],
      },
      {
        date: '2026-07-20',
        income: [],
        expense: [
          { currency: 'INR', amountMinor: 7_525 },
          { currency: 'USD', amountMinor: 10_000 },
        ],
      },
      {
        date: '2026-07-23',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 50_000 }],
      },
      {
        date: '2026-07-30',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 50_000 }],
      },
    ])
  })

  test('a future-dated transaction counts; the month range stays half-open', async () => {
    await createTxnFixture(scopeA, expenseA, {
      amount: '700',
      date: '2026-07-31',
    })
    await createTxnFixture(scopeA, expenseA, {
      amount: '800',
      date: '2026-08-01',
    })

    const july = await calendarMonth(scopeA, { month: '2026-07', today: TODAY })
    expect(july.days).toEqual([
      {
        date: '2026-07-31',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 70_000 }],
      },
    ])
    const august = await calendarMonth(scopeA, {
      month: '2026-08',
      today: TODAY,
    })
    expect(august.days).toEqual([
      {
        date: '2026-08-01',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 80_000 }],
      },
    ])
  })

  test('a soft-deleted transaction is excluded from the totals', async () => {
    const txn = await createTxnFixture(scopeA, expenseA, {
      amount: '500',
      date: '2026-07-01',
    })
    await softDeleteTransaction(scopeA, { id: txn.id }, NOW)
    const view = await calendarMonth(scopeA, { month: '2026-07', today: TODAY })
    expect(view.days).toEqual([])
    const day = await calendarDay(scopeA, { date: '2026-07-01', today: TODAY })
    expect(day.entries).toEqual([])
  })
})

describe('calendarMonth: projection dedupe (ADR-0007 ledger truth)', () => {
  test('posted today counts ONCE, as a transaction — not as a projection', async () => {
    // Monthly on the 15th: 06-15 and 07-15 are due by NOW.
    const ruleId = await insertRule(scopeA, expenseA, {
      title: 'Rent',
      amountMinor: 2_400_000,
      frequency: 'monthly',
      startDate: '2026-06-15',
      generateFromDate: '2026-06-15',
    })
    const run = await materializeForUser(scopeA, NOW)
    expect(run.transactionsCreated).toBe(2)

    const view = await calendarMonth(scopeA, { month: '2026-07', today: TODAY })
    // Exactly one ₹24,000 on today — the posted transaction; no projection.
    expect(view.days).toEqual([
      {
        date: TODAY,
        income: [],
        expense: [{ currency: 'INR', amountMinor: 2_400_000 }],
      },
    ])
    // Past days never project either: June shows only the posted row.
    const june = await calendarMonth(scopeA, { month: '2026-06', today: TODAY })
    expect(june.days).toEqual([
      {
        date: '2026-06-15',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 2_400_000 }],
      },
    ])

    const day = await calendarDay(scopeA, { date: TODAY, today: TODAY })
    expect(day.entries).toHaveLength(1)
    expect(day.entries[0]).toMatchObject({
      source: 'transaction',
      kind: 'expense',
      amountMinor: 2_400_000,
      currency: 'INR',
      title: 'from rule “Rent”',
      recurringRuleId: ruleId,
    })
    expect(day.entries[0]?.recurringOccurrenceId).not.toBeNull()
    expect(day.entries[0]?.id).not.toBeUndefined()
  })

  test('an UNPOSTED occurrence due today still projects', async () => {
    await insertRule(scopeA, expenseA, {
      title: 'Rent',
      amountMinor: 2_400_000,
      frequency: 'monthly',
      startDate: TODAY,
      generateFromDate: TODAY,
    })
    const view = await calendarMonth(scopeA, { month: '2026-07', today: TODAY })
    expect(view.days).toEqual([
      {
        date: TODAY,
        income: [],
        expense: [{ currency: 'INR', amountMinor: 2_400_000 }],
      },
    ])
    const day = await calendarDay(scopeA, { date: TODAY, today: TODAY })
    expect(day.entries).toHaveLength(1)
    expect(day.entries[0]).toMatchObject({
      source: 'projected',
      kind: 'expense',
      amountMinor: 2_400_000,
      currency: 'INR',
      title: 'Rent',
      recurringOccurrenceId: null,
    })
    expect('id' in (day.entries[0] ?? {})).toBe(false)
  })

  test('a trashed GENERATED transaction stays posted: no resurrection', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      title: 'Rent',
      amountMinor: 2_400_000,
      frequency: 'monthly',
      startDate: TODAY,
      generateFromDate: TODAY,
    })
    await materializeForUser(scopeA, NOW)
    const [posted] = await db
      .select({ id: transactionsTable.id })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    if (!posted) throw new Error('materialiser created no transaction')
    await softDeleteTransaction(scopeA, { id: posted.id }, NOW)

    // The ledger row keeps transaction_id set, so the day counts NEITHER the
    // trashed transaction NOR a resurrected projection: the ledger decides.
    const view = await calendarMonth(scopeA, { month: '2026-07', today: TODAY })
    expect(view.days).toEqual([])
    const day = await calendarDay(scopeA, { date: TODAY, today: TODAY })
    expect(day.entries).toEqual([])
  })
})

describe('calendarMonth: rule window', () => {
  test('an end date stops projecting (inclusive, nothing after it)', async () => {
    await insertRule(scopeA, expenseA, {
      endDate: '2026-07-20',
    })
    const view = await calendarMonth(scopeA, { month: '2026-07', today: TODAY })
    // Only the 07-16 occurrence is before the inclusive end; 07-23/07-30 are gone.
    expect(view.days).toEqual([
      {
        date: '2026-07-16',
        income: [],
        expense: [{ currency: 'INR', amountMinor: 50_000 }],
      },
    ])
  })

  test('paused and cancelled rules never project', async () => {
    await insertRule(scopeA, expenseA, {
      title: 'PausedRule',
      status: 'paused',
      pausedOn: '2026-06-01',
    })
    await insertRule(scopeA, expenseA, {
      title: 'CancelledRule',
      status: 'cancelled',
      cancelledOn: '2026-06-01',
    })
    const view = await calendarMonth(scopeA, { month: '2026-07', today: TODAY })
    expect(view.days).toEqual([])
  })
})

describe('calendarDay: entry shape and ordering', () => {
  test('income first, then expenses by creation order, projections last', async () => {
    // Created FIRST (earlier created_at) but listed after the income.
    const firstExpense = await createTxnFixture(scopeA, expenseA, {
      amount: '10',
      notes: 'Lunch note',
    })
    // Same kind, later created_at: second.
    const secondExpense = await createTxnFixture(
      scopeA,
      expenseA,
      { amount: '20' },
      LATER_TODAY,
    )
    // Income created last still leads the list.
    const income = await createTransaction(
      scopeA,
      {
        kind: 'income',
        amount: '1,000',
        date: TODAY,
        categoryId: incomeA,
      },
      LATER_TODAY,
    )
    // Two rules due 07-16, projected after the transactions, by title.
    const alpha = await insertRule(scopeA, expenseA, { title: 'Alpha' })
    const beta = await insertRule(scopeA, expenseA, {
      title: 'Beta',
      amountMinor: 30_000,
    })

    const day = await calendarDay(scopeA, { date: TODAY, today: TODAY })
    expect(day.date).toBe(TODAY)
    expect(day.entries.map((entry) => [entry.source, entry.title])).toEqual([
      ['transaction', 'Salary'], // income without notes → category name
      ['transaction', 'Lunch note'], // expense with notes → notes
      ['transaction', 'Rent'], // expense without notes → category name
    ])
    expect(day.entries[0]).toMatchObject({
      source: 'transaction',
      kind: 'income',
      amountMinor: 100_000,
      currency: 'INR',
      categoryId: incomeA,
      categoryName: 'Salary',
      categoryColor: '#22c55e',
      categoryIcon: 'tag',
      recurringRuleId: null,
      recurringOccurrenceId: null,
      id: income.id,
    })
    expect(day.entries[1]).toMatchObject({
      kind: 'expense',
      amountMinor: 1_000,
      id: firstExpense.id,
    })
    expect(day.entries[2]).toMatchObject({
      kind: 'expense',
      amountMinor: 2_000,
      id: secondExpense.id,
    })

    // A future day: only projections, deterministic title order, no row id.
    const future = await calendarDay(scopeA, {
      date: '2026-07-16',
      today: TODAY,
    })
    expect(future.entries.map((entry) => entry.title)).toEqual([
      'Alpha',
      'Beta',
    ])
    expect(future.entries[0]).toMatchObject({
      source: 'projected',
      kind: 'expense',
      amountMinor: 50_000,
      currency: 'INR',
      title: 'Alpha', // a projection names the RULE (not notes/category)
      categoryId: expenseA,
      categoryName: 'Rent',
      categoryColor: '#3b82f6',
      recurringRuleId: alpha,
      recurringOccurrenceId: null,
    })
    expect('id' in (future.entries[0] ?? {})).toBe(false)
    expect(future.entries[1]).toMatchObject({
      title: 'Beta',
      recurringRuleId: beta,
      amountMinor: 30_000,
    })
  })

  test('a past day shows only ledger transactions, never projections', async () => {
    await insertRule(scopeA, expenseA, {
      title: 'BackdatedRule',
      startDate: '2026-07-02',
      generateFromDate: '2026-07-02',
    })
    await createTxnFixture(scopeA, expenseA, { date: '2026-07-02' })
    const day = await calendarDay(scopeA, { date: '2026-07-02', today: TODAY })
    expect(day.entries).toHaveLength(1)
    expect(day.entries[0]).toMatchObject({ source: 'transaction' })
  })
})

describe('calendar read model: input validation', () => {
  test('rejects impossible dates and malformed months', async () => {
    const badDay = await appErrorOf(
      calendarDay(scopeA, { date: '2026-02-30', today: TODAY }),
    )
    expect(badDay).toMatchObject({ code: 'VALIDATION', status: 400 })
    const badMonth = await appErrorOf(
      calendarMonth(scopeA, { month: '2026-13', today: TODAY }),
    )
    expect(badMonth).toMatchObject({ code: 'VALIDATION', status: 400 })
  })
})

describe('calendar read model: two-user isolation (ADR-0004)', () => {
  test("user B sees none of user A's transactions, rules or postings", async () => {
    await insertRule(scopeA, expenseA)
    await materializeForUser(scopeA, NOW)
    await createTxnFixture(scopeA, expenseA, { amount: '300' })

    const monthB = await calendarMonth(scopeB, {
      month: '2026-07',
      today: TODAY,
    })
    expect(monthB.days).toEqual([])
    const todayB = await calendarDay(scopeB, { date: TODAY, today: TODAY })
    expect(todayB.entries).toEqual([])
    const futureB = await calendarDay(scopeB, {
      date: '2026-07-16',
      today: TODAY,
    })
    expect(futureB.entries).toEqual([])
  })
})
