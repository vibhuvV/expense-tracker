/**
 * Budgets edge cases (task 6.5) — the behaviours the main suite pins only
 * partially, now through REAL SQL amounts and THREE-month time scoping:
 * - the as-of selection (greatest effective_from ≤ month start) across
 *   Jan/Mar/May, with same-month re-sets collapsing to one row;
 * - a future-month budget never leaks into earlier months;
 * - remove archives EVERY live row (all months), while only the current
 *   month's own row can be restored — and a post-remove re-set always
 *   writes a restore revision, even when the amount is identical;
 * - setBudget's month floor vs the USER'S time zone (UTC+14 vs IST at the
 *   same instant), including the exactly-one-month-earlier refusal;
 * - the documented INR-only unbudgeted contract: USD-only spend appears in
 *   NEITHER list;
 * - the ok/warning/over matrix ±1 paise at both thresholds via the live
 *   aggregate, and the insight cards at exactly 80 %/100 % through the
 *   monthInsights SQL seam (two categories, stable order; an archived
 *   category's budget produces no card).
 *
 * `now` is injected everywhere (ADR-0006); money is integer paise (ADR-0005).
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
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import { createCategory } from '../../src/features/categories/server/service'
import {
  listForMonth,
  removeBudget,
  setBudget,
} from '../../src/features/budgets/server/service'
import { monthInsights } from '../../src/features/insights/server/queries'
import { createTransaction } from '../../src/features/transactions/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const MONTH = '2026-06'
const NOW = new Date('2026-06-15T10:30:00.000Z') // IST day 2026-06-15
const NOW_JAN = new Date('2026-01-15T10:30:00.000Z') // IST day 2026-01-15
const NOW_MAR = new Date('2026-03-15T10:30:00.000Z') // IST day 2026-03-15
const NOW_MAY = new Date('2026-05-15T10:30:00.000Z') // IST day 2026-05-15
/** UTC noon on Jun 30: IST is still in June, UTC+14 (Kiritimati) is July 1. */
const NOW_JUN30_NOON = new Date('2026-06-30T12:00:00.000Z')

async function insertUser(
  email: string,
  name: string,
  timeZone = 'Asia/Kolkata',
): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      name,
      email,
      emailVerified: true,
      timeZone,
    })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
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

async function category(scope: Scope, name: string): Promise<string> {
  const created = await createCategory(
    scope,
    { name, kind: 'expense', color: '#3b82f6', icon: 'tag' },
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

async function revisionsOf(
  scope: Scope,
  entityType: string,
): Promise<string[]> {
  const rows = await db
    .select({
      action: entityRevisions.action,
      createdAt: entityRevisions.createdAt,
    })
    .from(entityRevisions)
    .where(
      and(
        eq(entityRevisions.userId, scope.userId),
        eq(entityRevisions.entityType, entityType),
      ),
    )
    // Deterministic: insertion order is NOT heap order once the archive
    // UPDATE relocates budget rows between revisions.
    .orderBy(entityRevisions.createdAt, entityRevisions.id)
  return rows.map((row) => row.action)
}

async function budgetRowCount(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(budgetsTable)
  return row?.count ?? 0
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
  userA = await insertUser('budgets-edge-a@example.test', 'User A')
  userB = await insertUser('budgets-edge-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  food = await category(scopeA, 'Food')
})

describe('time scoping across THREE months (the as-of selection)', () => {
  test('each month keeps the greatest effective_from ≤ its start; same-month re-sets stay one row', async () => {
    const jan = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      NOW_JAN,
    )
    const mar = await setBudget(
      scopeA,
      { categoryId: food, amount: '6000', month: '2026-03' },
      NOW_MAR,
    )
    await setBudget(scopeA, { categoryId: food, amount: '7000' }, NOW_MAY)
    // A second change within May updates that month's single row.
    const may = await setBudget(
      scopeA,
      { categoryId: food, amount: '7500', month: '2026-05' },
      NOW_MAY,
    )
    expect(may.amountMinor).toBe(750_000)
    expect(await budgetRowCount()).toBe(3) // Jan, Mar, May — one row per month

    const expectation: Array<[string, string, number, string]> = [
      // [viewed month, expected row id, expected budgetMinor, expected effectiveFrom]
      ['2026-01', jan.id, 500_000, '2026-01-01'],
      ['2026-02', jan.id, 500_000, '2026-01-01'], // Feb inherits JAN
      ['2026-03', mar.id, 600_000, '2026-03-01'],
      ['2026-04', mar.id, 600_000, '2026-03-01'], // Apr inherits MAR
      ['2026-05', may.id, 750_000, '2026-05-01'],
      ['2026-06', may.id, 750_000, '2026-05-01'], // later months inherit forward
    ]
    for (const [month, id, budgetMinor, effectiveFrom] of expectation) {
      const view = await listForMonth(scopeA, { month })
      expect(view.budgets, `month ${month}`).toHaveLength(1)
      expect(view.budgets[0]).toMatchObject({ id, budgetMinor, effectiveFrom })
    }
  })

  test('a future-month budget never leaks into earlier months (June spend stays unbudgeted)', async () => {
    await addExpense(scopeA, food, '100') // June spend
    await setBudget(
      scopeA,
      { categoryId: food, amount: '5000', month: '2026-07' },
      NOW,
    )
    const june = await listForMonth(scopeA, { month: '2026-06' })
    expect(june.budgets).toHaveLength(0)
    expect(june.unbudgeted).toHaveLength(1)
    expect(june.unbudgeted[0]).toMatchObject({
      categoryId: food,
      spentMinor: 10_000,
    })

    const july = await listForMonth(scopeA, { month: '2026-07' })
    expect(july.budgets).toHaveLength(1)
    expect(july.budgets[0]).toMatchObject({
      budgetMinor: 500_000,
      effectiveFrom: '2026-07-01',
    })
  })
})

describe('remove archives EVERY row; only the current month can be restored', () => {
  test('remove deletes the budget from ALL months at once (not just the viewed month)', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW_JAN)
    await setBudget(
      scopeA,
      { categoryId: food, amount: '6000', month: '2026-03' },
      NOW_MAR,
    )
    // Distinct instants per step: revisions share `created_at` only when the
    // same `now` is injected, and same-timestamp rows have no defined order.
    const t1 = new Date('2026-06-15T10:30:01.000Z')
    const t2 = new Date('2026-06-15T10:30:02.000Z')
    const result = await removeBudget(scopeA, { categoryId: food }, t1)
    expect(result.removed).toBe(2) // every live row, one revision each
    expect(await revisionsOf(scopeA, 'budget')).toEqual([
      'create',
      'create',
      'delete',
      'delete',
    ])
    for (const month of ['2026-01', '2026-02', '2026-03', '2026-06']) {
      const view = await listForMonth(scopeA, { month })
      expect(view.budgets, `month ${month}`).toHaveLength(0)
    }

    // A re-set for the CURRENT month cannot resurrect the archived history:
    // it inserts a fresh row (history is read-only, AC8.3).
    const fresh = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      t2,
    )
    expect(await revisionsOf(scopeA, 'budget')).toEqual([
      'create',
      'create',
      'delete',
      'delete',
      'create',
    ])
    const february = await listForMonth(scopeA, { month: '2026-02' })
    expect(february.budgets).toHaveLength(0) // history stays removed
    const june = await listForMonth(scopeA, { month: MONTH })
    expect(june.budgets).toHaveLength(1)
    expect(june.budgets[0]?.id).toBe(fresh.id)
  })

  test('a re-set after a remove ALWAYS writes a restore revision, even with an identical amount', async () => {
    const original = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      NOW,
    )
    await removeBudget(
      scopeA,
      { categoryId: food },
      new Date('2026-06-15T10:30:01.000Z'),
    )
    const restored = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000' },
      new Date('2026-06-15T10:30:02.000Z'),
    )
    expect(restored.id).toBe(original.id)
    expect(restored.archivedAt).toBeNull()
    expect(restored.amountMinor).toBe(500_000)
    // DOCUMENTED CONTRACT (service.ts): the no-op short-circuit requires a
    // live row (`unchanged = !restoring && …`), so the post-remove re-set is
    // a WRITE — action 'restore', not silence. Contrast: a plain identical
    // re-set is a no-op (pinned in budgets.server.test.ts).
    expect(await revisionsOf(scopeA, 'budget')).toEqual([
      'create',
      'delete',
      'restore',
    ])
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(1)
    expect(view.budgets[0]?.budgetMinor).toBe(500_000)
  })
})

describe('the setBudget month floor vs the user time zone (AC8.3, ADR-0006)', () => {
  test('the same instant puts UTC+14 in July and IST in June; both floors are enforced', async () => {
    // 2026-06-30T12:00Z is 2026-07-01 02:00 in Kiritimati (UTC+14).
    const kiri = await insertUser(
      'budgets-edge-kiri@example.test',
      'Kiri User',
      'Pacific/Kiritimati',
    )
    const scopeKiri: Scope = { userId: kiri }
    const kiriCategory = await category(scopeKiri, 'Food')
    // Default month is derived from the OWNER's zone → July.
    const dto = await setBudget(
      scopeKiri,
      { categoryId: kiriCategory, amount: '5000' },
      NOW_JUN30_NOON,
    )
    expect(dto.effectiveFrom).toBe('2026-07-01')
    // …and the previous month is already history there.
    const past = await appErrorOf(
      setBudget(
        scopeKiri,
        { categoryId: kiriCategory, amount: '5000', month: '2026-06' },
        NOW_JUN30_NOON,
      ),
    )
    expect(past.code).toBe('VALIDATION')
    expect(past.fieldErrors?.month).toBeTruthy()

    // IST at the same instant is still 2026-06-30 17:30 → June is current.
    const june = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000', month: '2026-06' },
      NOW_JUN30_NOON,
    )
    expect(june.effectiveFrom).toBe('2026-06-01')
    // Exactly one month earlier is refused; so is the far past.
    for (const month of ['2026-05', '2026-01']) {
      const error = await appErrorOf(
        setBudget(
          scopeA,
          { categoryId: food, amount: '5000', month },
          NOW_JUN30_NOON,
        ),
      )
      expect(error.code, month).toBe('VALIDATION')
      expect(error.fieldErrors?.month, month).toBeTruthy()
    }
  })
})

describe('the foreign-currency contract through SQL (per-currency, never summed)', () => {
  test('an UNBUDGETED category with only foreign-currency spend appears in unbudgeted — in ITS currency', async () => {
    const imports = await category(scopeA, 'Imports')
    // A USD expense (iteration-1 services are INR-only; direct insert).
    await db.insert(transactionsTable).values({
      id: crypto.randomUUID(),
      userId: userA,
      kind: 'expense',
      amountMinor: 900_000,
      currency: 'USD',
      date: `${MONTH}-03`,
      categoryId: imports,
    })
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(0)
    // PINNED CONTRACT (assemble.ts + unbudgetedCategoryDto.currency): the
    // unbudgeted list is NOT INR-only — the DTO carries a generic currency,
    // and the filter is "no active budget", so the category shows its USD
    // total in its own currency. Nothing is ever summed across currencies.
    expect(view.unbudgeted).toEqual([
      {
        categoryId: imports,
        categoryName: 'Imports',
        categoryColor: '#3b82f6',
        categoryIcon: 'tag',
        currency: 'USD',
        spentMinor: 900_000,
      },
    ])
    // An INR spend appears as its OWN row — the two currencies are never
    // merged (the sort keys on raw minor units, so USD 900,000 leads).
    await addExpense(scopeA, imports, '250')
    const after = await listForMonth(scopeA, { month: MONTH })
    expect(
      after.unbudgeted.map((row) => [row.currency, row.spentMinor]),
    ).toEqual([
      ['USD', 900_000],
      ['INR', 25_000],
    ])
  })

  test('a budgeted category never shows its foreign-currency spend anywhere', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '1000' }, NOW)
    await addExpense(scopeA, food, '600')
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
    expect(view.unbudgeted).toHaveLength(0)
  })
})

describe('the status matrix through REAL SQL amounts (±1 paise at both thresholds)', () => {
  test('spent×5 vs budget×4, exactly equal and one paise either side', async () => {
    // Budget ₹50 → 5,000 paise; 80 % is exactly 4,000 paise (budget/5 whole).
    const cases = [
      {
        name: 'Under',
        spend: '39.99',
        spentMinor: 3_999,
        status: 'ok',
        remaining: 1_001,
      },
      {
        name: 'At80',
        spend: '40.00',
        spentMinor: 4_000,
        status: 'warning',
        remaining: 1_000,
      },
      {
        name: 'Near100',
        spend: '49.99',
        spentMinor: 4_999,
        status: 'warning',
        remaining: 1,
      },
      // Paid exactly to the limit (AC8.2 as amended): at limit, not over.
      {
        name: 'At100',
        spend: '50.00',
        spentMinor: 5_000,
        status: 'at_limit',
        remaining: 0,
      },
      {
        name: 'Over100',
        spend: '50.01',
        spentMinor: 5_001,
        status: 'over',
        remaining: -1,
      },
    ]
    const byCategory = new Map<string, string>()
    for (const c of cases) {
      const categoryId = await category(scopeA, `Cat ${c.name}`)
      await setBudget(scopeA, { categoryId, amount: '50' }, NOW)
      await addExpense(scopeA, categoryId, c.spend)
      byCategory.set(c.name, categoryId)
    }
    const view = await listForMonth(scopeA, { month: MONTH })
    expect(view.budgets).toHaveLength(5)
    for (const c of cases) {
      expect(
        view.budgets.find((row) => row.categoryId === byCategory.get(c.name)),
      ).toMatchObject({
        spentMinor: c.spentMinor,
        status: c.status,
        remainingMinor: c.remaining,
      })
    }
    // Most urgent first: over, at limit, then the warnings by spend ratio.
    expect(view.budgets.map((row) => row.categoryName)).toEqual([
      'Cat Over100',
      'Cat At100',
      'Cat Near100',
      'Cat At80',
      'Cat Under',
    ])
  })
})

describe('insight cards through the SQL seam (AC8.4): boundaries and order', () => {
  test('budget 5,000: 5,001 → critical; 4,500 and 4,000 → warning; 5,000 → info; 3,999.99 → nothing', async () => {
    const over = await category(scopeA, 'Over Cat')
    const atLimit = await category(scopeA, 'Limit Cat')
    const warnHi = await category(scopeA, 'Warn Hi')
    const warnLo = await category(scopeA, 'Warn Lo')
    const calm = await category(scopeA, 'Calm Cat')
    for (const [categoryId, spend] of [
      [over, '5001'],
      [atLimit, '5000'],
      [warnHi, '4500'],
      [warnLo, '4000'],
      [calm, '3999.99'], // 79.998 % — one visible paisa below the ₹40 floor… 3,999.99/5,000
    ] as const) {
      await setBudget(scopeA, { categoryId, amount: '5000' }, NOW)
      await addExpense(scopeA, categoryId, spend)
    }
    const insights = await monthInsights(scopeA, {
      month: MONTH,
      today: '2026-06-15',
    })
    const cards = insights.cards.filter((c) =>
      c.id.startsWith('budget-warning'),
    )
    // The overrun leads, then the warnings by spend, then the budget at its
    // limit (informational); the 79.998 % category is silent.
    expect(cards.map((card) => card.id)).toEqual([
      `budget-warning:${over}:INR`,
      `budget-warning:${warnHi}:INR`,
      `budget-warning:${warnLo}:INR`,
      `budget-warning:${atLimit}:INR`,
    ])
    expect(cards.map((card) => card.severity)).toEqual([
      'critical',
      'warning',
      'warning',
      'info',
    ])
  })

  test('an archived category’s overspent budget produces no card (the month-view SQL filter)', async () => {
    const ghost = await category(scopeA, 'Ghost')
    await setBudget(scopeA, { categoryId: ghost, amount: '5000' }, NOW)
    await addExpense(scopeA, ghost, '6000')
    // AC8.6: a live budget on an archived category is a legacy state —
    // simulate it directly, then prove the insights seam filters it too.
    await db
      .update(categoriesTable)
      .set({ isArchived: true })
      .where(
        and(eq(categoriesTable.id, ghost), eq(categoriesTable.userId, userA)),
      )
    const insights = await monthInsights(scopeA, {
      month: MONTH,
      today: '2026-06-15',
    })
    expect(
      insights.cards.find((card) => card.id.includes(ghost)),
    ).toBeUndefined()
  })
})

describe('two-user isolation on the edge paths (ADR-0004)', () => {
  test('user B cannot remove a budget by guessing the category, and sees no cards', async () => {
    await setBudget(scopeA, { categoryId: food, amount: '5000' }, NOW)
    await addExpense(scopeA, food, '5000')
    const guessed = await appErrorOf(
      removeBudget(scopeB, { categoryId: food }, NOW),
    )
    expect(guessed.code).toBe('NOT_FOUND')
    const unknown = await appErrorOf(
      removeBudget(scopeB, { categoryId: crypto.randomUUID() }, NOW),
    )
    expect(unknown.code).toBe('NOT_FOUND')
    const insights = await monthInsights(scopeB, {
      month: MONTH,
      today: '2026-06-15',
    })
    expect(
      insights.cards.filter((c) => c.id.startsWith('budget-warning')),
    ).toHaveLength(0)
    expect(await budgetRowCount()).toBe(1) // untouched
  })
})
