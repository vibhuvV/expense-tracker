/**
 * Budgets service against a real PostgreSQL (task 6.1, AC8.1–AC8.6):
 * effective_from time-scoping (a change mid-month keeps earlier months),
 * remove/re-set, the AC2.4 category archive guard, spent semantics
 * (generated INCLUDED, soft-deleted EXCLUDED, per currency), the unbudgeted
 * list, revisions, and two-user isolation (ADR-0004). The insight wiring is
 * proven end-to-end at the exact 80 %/100 % boundaries via monthInsights —
 * including the at-limit state (AC8.2 as amended by FIN-02).
 *
 * `now` is injected into every mutation (no clock mocking); NOW_JAN and
 * NOW_MAR are mid-month instants so the IST day is the 15th.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { and, eq, sql } from 'drizzle-orm'

import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import {
  budgets as budgetsTable,
  categories as categoriesTable,
  entityRevisions,
  recurringRules,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import {
  archiveCategory,
  createCategory,
  updateCategory,
} from '../../src/features/categories/server/service'
import {
  listForMonth,
  removeBudget,
  setBudget,
} from '../../src/features/budgets/server/service'
import { monthInsights } from '../../src/features/insights/server/queries'
import {
  createTransaction,
  softDeleteTransaction,
} from '../../src/features/transactions/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW_JAN = new Date('2026-01-15T10:30:00.000Z') // IST day 2026-01-15
const NOW_MAR = new Date('2026-03-15T10:30:00.000Z') // IST day 2026-03-15
const MONTH = '2026-06'
const NOW = new Date('2026-06-15T10:30:00.000Z') // IST day 2026-06-15
/** A tick after NOW: multi-write revision sequences order by (createdAt, id). */
const NOW_NEXT = new Date(NOW.getTime() + 1)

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
  kind: 'expense' | 'income' = 'expense',
): Promise<string> {
  const created = await createCategory(
    scope,
    { name, kind, color: '#3b82f6', icon: 'tag' },
    NOW,
  )
  return created.id
}

function addExpense(
  scope: Scope,
  categoryId: string,
  amount: string,
  date = `${MONTH}-02`,
) {
  return createTransaction(
    scope,
    { kind: 'expense', amount, date, categoryId },
    NOW,
  )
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

/** A recurring rule row (the "generated" transaction's FK target). */
async function insertRule(scope: Scope, categoryId: string): Promise<string> {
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
      startDate: `${MONTH}-01`,
      generateFromDate: `${MONTH}-01`,
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .returning({ id: recurringRules.id })
  if (!row) throw new Error('rule insert returned no row')
  return row.id
}

/** Marks an existing transaction as recurring-generated (Phase 4 columns). */
async function markGenerated(
  scope: Scope,
  transactionId: string,
  ruleId: string,
): Promise<void> {
  await db
    .update(transactionsTable)
    .set({ recurringRuleId: ruleId })
    .where(
      and(
        eq(transactionsTable.id, transactionId),
        eq(transactionsTable.userId, scope.userId),
      ),
    )
}

async function revisionsOf(
  scope: Scope,
  entityType: string,
): Promise<Array<{ action: string; entityId: string }>> {
  const rows = await db
    .select({
      action: entityRevisions.action,
      entityId: entityRevisions.entityId,
    })
    .from(entityRevisions)
    .where(
      and(
        eq(entityRevisions.userId, scope.userId),
        eq(entityRevisions.entityType, entityType),
      ),
    )
    // Deterministic: insertion order is NOT heap order once later writes
    // relocate the underlying rows between revisions.
    .orderBy(entityRevisions.createdAt, entityRevisions.id)
  return rows
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope
let food = ''

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('budgets-a@example.test', 'User A')
  userB = await insertUser('budgets-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  food = await category(scopeA, 'Food')
})

describe('setBudget: rows, months and revisions', () => {
  test('creates a row effective from the month first day (AC8.1)', async () => {
    const dto = await setBudget(
      scopeA,
      { categoryId: food, amount: '5,000' },
      NOW,
    )
    expect(dto).toMatchObject({
      categoryId: food,
      amountMinor: 500_000,
      currency: 'INR',
      effectiveFrom: '2026-06-01',
      archivedAt: null,
    })
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(budgetsTable)
    expect(count?.count).toBe(1)
    expect((await revisionsOf(scopeA, 'budget')).map((r) => r.action)).toEqual([
      'create',
    ])
  })

  test('a second change within the same month UPDATES the same row (one value per month)', async () => {
    const first = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      NOW,
    )
    const second = await setBudget(
      scopeA,
      { categoryId: food, amount: '7000', month: MONTH },
      NOW_NEXT,
    )
    expect(second.id).toBe(first.id)
    expect(second.amountMinor).toBe(700_000)
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(budgetsTable)
    expect(count?.count).toBe(1)
    expect((await revisionsOf(scopeA, 'budget')).map((r) => r.action)).toEqual([
      'create',
      'update',
    ])
  })

  test('an identical re-set is a no-op without a revision', async () => {
    const first = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      NOW,
    )
    const second = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      NOW,
    )
    expect(second).toEqual(first)
    expect(await revisionsOf(scopeA, 'budget')).toHaveLength(1)
  })

  test('refuses a month before the current one (AC8.3: changes apply from now on)', async () => {
    const error = await appErrorOf(
      setBudget(
        scopeA,
        { categoryId: food, amount: '5000', month: '2026-01' },
        NOW_MAR,
      ),
    )
    expect(error.code).toBe('VALIDATION')
    expect(error.fieldErrors?.month).toBeTruthy()
  })

  test('accepts a future month (planning ahead)', async () => {
    const dto = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000', month: '2026-07' },
      NOW,
    )
    expect(dto.effectiveFrom).toBe('2026-07-01')
  })
})

describe('AC8.3: changing a budget mid-month keeps earlier months', () => {
  test('a change in March leaves January and February on the old value', async () => {
    const jan = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      NOW_JAN,
    )
    const mar = await setBudget(
      scopeA,
      { categoryId: food, amount: '6000' },
      NOW_MAR,
    )
    expect(mar.id).not.toBe(jan.id)

    const february = await listForMonth(scopeA, { month: '2026-02' })
    expect(february.budgets).toHaveLength(1)
    expect(february.budgets[0]).toMatchObject({
      id: jan.id,
      budgetMinor: 500_000,
      effectiveFrom: '2026-01-01',
    })

    const march = await listForMonth(scopeA, { month: '2026-03' })
    expect(march.budgets[0]).toMatchObject({
      id: mar.id,
      budgetMinor: 600_000,
      effectiveFrom: '2026-03-01',
    })

    // Later months inherit the most recent budget…
    const april = await listForMonth(scopeA, { month: '2026-04' })
    expect(april.budgets[0]?.budgetMinor).toBe(600_000)
    // …and the historical month is untouched by the March edit below.
    await setBudget(
      scopeA,
      { categoryId: food, amount: '7000', month: '2026-03' },
      NOW_MAR,
    )
    const january = await listForMonth(scopeA, { month: '2026-01' })
    expect(january.budgets[0]).toMatchObject({
      id: jan.id,
      budgetMinor: 500_000,
    })
  })
})

describe('removeBudget (AC8.1) and the re-set path', () => {
  test('removes the budget from the month view and writes delete revisions', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW)
    const result = await removeBudget(scopeA, { categoryId: food }, NOW_NEXT)
    expect(result).toEqual({ categoryId: food, removed: 1 })
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(0)
    expect((await revisionsOf(scopeA, 'budget')).map((r) => r.action)).toEqual([
      'create',
      'delete',
    ])
  })

  test('removal is idempotent and the category returns to unbudgeted when it has spend', async () => {
    await addExpense(scopeA, food, '100')
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW)
    await removeBudget(scopeA, { categoryId: food }, NOW)
    const second = await removeBudget(scopeA, { categoryId: food }, NOW)
    expect(second.removed).toBe(0)
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(0)
    expect(view.unbudgeted[0]).toMatchObject({
      categoryId: food,
      spentMinor: 10_000,
    })
  })

  test('re-setting after a remove RESTORES the month row (archived_at cleared)', async () => {
    const original = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      NOW,
    )
    await removeBudget(scopeA, { categoryId: food }, NOW_NEXT)
    const restored = await setBudget(
      scopeA,
      { categoryId: food, amount: '4500' },
      new Date(NOW.getTime() + 2),
    )
    expect(restored.id).toBe(original.id)
    expect(restored.archivedAt).toBeNull()
    expect(restored.amountMinor).toBe(450_000)
    expect((await revisionsOf(scopeA, 'budget')).map((r) => r.action)).toEqual([
      'create',
      'delete',
      'restore',
    ])
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(1)
  })
})

describe('the AC2.4 category guards', () => {
  test('a budget cannot reference an archived category', async () => {
    await archiveCategory(scopeA, { id: food }, NOW)
    const error = await appErrorOf(
      setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW),
    )
    expect(error.code).toBe('VALIDATION')
    expect(error.message).toContain('archived')
  })

  test('a budget cannot reference an income category (A9)', async () => {
    const salary = await category(scopeA, 'Salary', 'income')
    const error = await appErrorOf(
      setBudget(scopeA, { categoryId: salary, amount: '5000' }, NOW),
    )
    expect(error.code).toBe('VALIDATION')
    expect(error.fieldErrors?.categoryId).toContain('expense')
  })

  test('a foreign category is NOT_FOUND, never a leak (AC2.4 isolation)', async () => {
    const error = await appErrorOf(
      setBudget(scopeB, { categoryId: food, amount: '5000' }, NOW),
    )
    expect(error.code).toBe('NOT_FOUND')
  })

  test('budgets of archived categories are hidden from the month view (AC8.6)', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW)
    await addExpense(scopeA, food, '100')
    // The completed AC2.4 guard (categories suite) refuses archiving a
    // budgeted category and setBudget refuses archived categories, so a
    // LIVE budget row on an archived category can only be a legacy state —
    // simulate it directly to prove the month view's SQL filters.
    await db
      .update(categoriesTable)
      .set({ isArchived: true })
      .where(eq(categoriesTable.id, food))
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(0)
    expect(view.unbudgeted).toHaveLength(0) // archived category: hidden entirely
  })
})

describe('spent semantics (AC8.2 data)', () => {
  test('status crosses the exact boundaries: 80 % warning, exactly 100 % at limit, above it over', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '1000' }, NOW)
    await addExpense(scopeA, food, '400')
    await addExpense(scopeA, food, '400')
    let view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets[0]).toMatchObject({
      spentMinor: 80_000,
      remainingMinor: 20_000,
      status: 'warning',
      reason: '₹200.00 left of ₹1,000.00 — 80 % or more used.',
    })
    await addExpense(scopeA, food, '200')
    // Paid exactly to the limit (AC8.2 as amended): at limit, never over.
    view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets[0]).toMatchObject({
      spentMinor: 100_000,
      remainingMinor: 0,
      status: 'at_limit',
      reason: 'Fully used — ₹1,000.00 of ₹1,000.00. Anything more is over.',
      categoryIsFixed: false,
    })
    await addExpense(scopeA, food, '0.01')
    view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets[0]).toMatchObject({
      spentMinor: 100_001,
      remainingMinor: -1,
      status: 'over',
      reason: '₹0.01 over the ₹1,000.00 limit.',
    })
  })

  test('spend outside the month and in other currencies is not summed into the budget', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '1000' }, NOW)
    await addExpense(scopeA, food, '600', `${MONTH}-02`)
    await addExpense(scopeA, food, '600', '2026-07-02') // next month
    // A USD row (direct insert; iteration 1 services are INR-only).
    await db.insert(transactionsTable).values({
      id: crypto.randomUUID(),
      userId: userA,
      kind: 'expense',
      amountMinor: 900_000,
      currency: 'USD',
      date: `${MONTH}-03`,
      categoryId: food,
    })
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets[0]).toMatchObject({ spentMinor: 60_000, status: 'ok' })
  })

  test('recurring-GENERATED spend is included', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '2000' }, NOW)
    const ruleId = await insertRule(scopeA, food)
    const txn = await addExpense(scopeA, food, '1000')
    await markGenerated(scopeA, txn.id, ruleId)
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets[0]).toMatchObject({ spentMinor: 100_000 })
  })

  test('soft-deleted spend is excluded (ADR-0015)', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '2000' }, NOW)
    const kept = await addExpense(scopeA, food, '500')
    const trashed = await addExpense(scopeA, food, '1500')
    await softDeleteTransaction(scopeA, { id: trashed.id }, NOW)
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets[0]).toMatchObject({ spentMinor: 50_000, status: 'ok' })
    expect(kept.id).toBeTruthy()
  })

  test('the unbudgeted list carries spend of categories without an active budget (AC8.5)', async () => {
    const transport = await category(scopeA, 'Transport')
    await addExpense(scopeA, food, '100') // budgeted below → not unbudgeted
    await addExpense(scopeA, transport, '250')
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW)
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(1)
    expect(view.unbudgeted).toEqual([
      {
        categoryId: transport,
        categoryName: 'Transport',
        categoryColor: '#3b82f6',
        categoryIcon: 'tag',
        currency: 'INR',
        spentMinor: 25_000,
      },
    ])
    // Coverage (AC8.5) is the same spend split by "has a budget": ₹10 of
    // the month's ₹35 sits in a budgeted category.
    expect(view.coverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: 10_000,
        unbudgetedMinor: 25_000,
        coveredPercent: 10_000 / 35_000,
      },
    ])
  })
})

describe('insight wiring (AC8.4 end to end)', () => {
  test('a budget at exactly 100 % produces an informational card, never a critical one', async () => {
    await addExpense(scopeA, food, '1000')
    await setBudget(scopeA, { categoryId: food, amount: '1000' }, NOW)
    const insights = await monthInsights(scopeA, {
      month: MONTH,
      today: '2026-06-15',
    })
    const card = insights.cards.find((c) => c.id.startsWith('budget-warning'))
    expect(card).toMatchObject({
      id: `budget-warning:${food}:INR`,
      severity: 'info',
      title: 'Food budget fully used',
      link: `/budgets?month=${MONTH}`,
    })
  })

  test('a fixed commitment paid exactly to its limit raises no card; one paise over is critical', async () => {
    await addExpense(scopeA, food, '1000')
    await setBudget(scopeA, { categoryId: food, amount: '1000' }, NOW)
    await updateCategory(scopeA, { id: food, isFixed: true }, NOW)

    const atLimit = await monthInsights(scopeA, {
      month: MONTH,
      today: '2026-06-15',
    })
    expect(
      atLimit.cards.find((c) => c.id.startsWith('budget-warning')),
    ).toBeUndefined()
    // The month view reads the same spend as paid in full.
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets[0]).toMatchObject({
      status: 'at_limit',
      categoryIsFixed: true,
      reason: 'Paid in full — exactly the ₹1,000.00 planned. Not an overrun.',
    })

    await addExpense(scopeA, food, '0.01')
    const over = await monthInsights(scopeA, {
      month: MONTH,
      today: '2026-06-15',
    })
    expect(
      over.cards.find((c) => c.id.startsWith('budget-warning')),
    ).toMatchObject({ severity: 'critical' })
  })

  test('a budget at exactly 80 % produces a warning card; 79.99 % none', async () => {
    await addExpense(scopeA, food, '400')
    await addExpense(scopeA, food, '400')
    await setBudget(scopeA, { categoryId: food, amount: '1000' }, NOW)
    const at80 = await monthInsights(scopeA, {
      month: MONTH,
      today: '2026-06-15',
    })
    expect(
      at80.cards.find((c) => c.id.startsWith('budget-warning'))?.severity,
    ).toBe('warning')

    await setBudget(scopeA, { categoryId: food, amount: '1001' }, NOW) // 79.92 %
    const below = await monthInsights(scopeA, {
      month: MONTH,
      today: '2026-06-15',
    })
    expect(
      below.cards.find((c) => c.id.startsWith('budget-warning')),
    ).toBeUndefined()
  })

  test('another user’s budgets never leak into the cards', async () => {
    await addExpense(scopeA, food, '1000')
    await setBudget(scopeA, { categoryId: food, amount: '1000' }, NOW)
    const insights = await monthInsights(scopeB, {
      month: MONTH,
      today: '2026-06-15',
    })
    expect(
      insights.cards.find((c) => c.id.startsWith('budget-warning')),
    ).toBeUndefined()
  })
})

describe('two-user isolation (ADR-0004)', () => {
  test('user B sees none of user A’s budgets', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW)
    const view = await listForMonth(scopeB, { month: MONTH })
    expect(view.budgets).toHaveLength(0)
    expect(view.unbudgeted).toHaveLength(0)
    expect(view.coverage).toEqual([]) // nothing of user A's spend is totalled
  })

  test('user B cannot remove a budget of user A’s category', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW)
    const error = await appErrorOf(
      removeBudget(scopeB, { categoryId: food }, NOW),
    )
    expect(error.code).toBe('NOT_FOUND')
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(1)
  })
})
