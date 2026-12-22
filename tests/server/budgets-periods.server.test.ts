/**
 * BUD-01 — rollover and annual budgets through the REAL services (plan
 * task 4.9, docs/BUD_01_ROLLOVER_BUDGETS_PLAN.md §Tests, server wave):
 * - the roadmap's first (two empty months then a 12,000 month), second
 *   (first month over → January restarts at the base) and fourth (health
 *   with a carry) fixtures, through setBudget + listForMonth;
 * - the backdated January purchase: later carry-ins fall, and every
 *   reader agrees — the month view, the insight card (which names the
 *   carried-in part), the health score (status unchanged) and the MCP
 *   summary (new fields present, text composed) — the reader cross-check
 *   follows budget-at-limit.server.test.ts;
 * - history through setBudget + listForMonth: amount-only edits inherit
 *   the period and cap, the D5 month defaults (a switch lands on the
 *   NEXT month, an explicit month wins), the mid-year switch never
 *   fabricates carry, revisions record the period diffs, Trash restore
 *   (restoreBudget) and the re-set path both resume the run;
 * - validation refusals (opening carry on a continuing/non-rollover row,
 *   cap on a non-rollover row) and the explicit `carryCap: null` clear;
 * - annual: year-to-date spend from 1 January even when the row was
 *   created later (D6), funding ÷ 12 rounded, months elapsed 1–12, the
 *   next-January switch default;
 * - archived rows stop governing (a gap opens); two-user isolation.
 *
 * `now` is injected everywhere (ADR-0006) so the suite time-travels
 * between months without waiting; money is integer paise (ADR-0005).
 * Monthly budgets' byte-identical output is pinned on one row below (the
 * FIN-01 December expectations themselves stay in budgets.server.test.ts
 * and budget-at-limit.server.test.ts).
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { sql } from 'drizzle-orm'

import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import { budgets as budgetsTable, users } from '../../src/db/schema'
import { createCategory } from '../../src/features/categories/server/service'
import {
  listBudgetRevisions,
  listForMonth,
  removeBudget,
  restoreBudget,
  setBudget,
} from '../../src/features/budgets/server/service'
import { healthScore } from '../../src/features/health-score/server/queries'
import { monthInsights } from '../../src/features/insights/server/queries'
import { getMcpDashboardSummary } from '../../src/features/mcp/server/service'
import { createTransaction } from '../../src/features/transactions/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

/** Mid-month instants so the IST day is the 15th (the existing suites' pattern). */
const NOW_DEC = new Date('2025-12-15T10:30:00.000Z') // IST day 2025-12-15
const NOW_JAN = new Date('2026-01-15T10:30:00.000Z') // IST day 2026-01-15
const NOW_MAR = new Date('2026-03-15T10:30:00.000Z') // IST day 2026-03-15
const NOW_JUN = new Date('2026-06-15T10:30:00.000Z') // IST day 2026-06-15
/** A tick after a given now: multi-write sequences order by (createdAt, id). */
const after = (now: Date, ms = 1) => new Date(now.getTime() + ms)

async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

async function category(scope: Scope, name: string): Promise<string> {
  const created = await createCategory(
    scope,
    { name, kind: 'expense', color: '#3b82f6', icon: 'tag' },
    NOW_JUN,
  )
  return created.id
}

/** An expense through the transactions service — the backdated-purchase path. */
function addExpense(
  scope: Scope,
  categoryId: string,
  amount: string,
  date: string,
  now: Date,
) {
  return createTransaction(
    scope,
    { kind: 'expense', amount, date, categoryId },
    now,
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

async function budgetRowCount(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(budgetsTable)
  return row?.count ?? 0
}

/** The budget row of one month view (every fixture here budgets one category). */
async function singleBudget(scope: Scope, month: string) {
  const view = await listForMonth(scope, { month })
  expect(view.budgets, `month ${month}`).toHaveLength(1)
  return view.budgets[0]!
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('budgets-periods-a@example.test', 'User A')
  userB = await insertUser('budgets-periods-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
})

describe('the roadmap fixtures through the services (plan §Model)', () => {
  test('two empty months then a 12,000 month: 10,000 carries in, 3,000 carries out (fixture 1)', async () => {
    const travel = await category(scopeA, 'Travel')
    await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '5000',
        periodKind: 'rollover',
        month: '2026-01',
      },
      NOW_JAN,
    )
    // The March purchase is recorded while "today" is January: future-dated,
    // exactly what a planned trip is.
    await addExpense(scopeA, travel, '12000', '2026-03-09', NOW_JAN)

    // March: January's and February's unused 5,000 each carry in.
    const march = await singleBudget(scopeA, '2026-03')
    expect(march).toMatchObject({
      periodKind: 'rollover',
      baseMinor: 500_000,
      carryInMinor: 1_000_000,
      budgetMinor: 1_500_000,
      spentMinor: 1_200_000,
      remainingMinor: 300_000,
      carriesOutMinor: 300_000,
      // 12,000 of 15,000 is exactly 80 % — a warning, never an overrun.
      status: 'warning',
      reason:
        '₹3,000.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in) — 80 % or more used.',
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
    })

    // April lives on what March carried out.
    const april = await singleBudget(scopeA, '2026-04')
    expect(april).toMatchObject({
      periodKind: 'rollover',
      baseMinor: 500_000,
      carryInMinor: 300_000,
      budgetMinor: 800_000,
      spentMinor: 0,
      remainingMinor: 800_000,
      carriesOutMinor: 800_000,
      status: 'ok',
    })
  })

  test('the first month over carries nothing to January — the new month restarts at the base (fixture 2)', async () => {
    const travel = await category(scopeA, 'Travel')
    await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '5000',
        periodKind: 'rollover',
        month: '2025-12',
      },
      NOW_DEC,
    )
    await addExpense(scopeA, travel, '5991.82', '2025-12-20', NOW_DEC)

    const december = await singleBudget(scopeA, '2025-12')
    expect(december).toMatchObject({
      periodKind: 'rollover',
      carryInMinor: 0, // no opening carry: the run starts empty
      budgetMinor: 500_000,
      spentMinor: 599_182,
      remainingMinor: -99_182,
      status: 'over',
      carriesOutMinor: 0, // a deficit carries nothing
      reason:
        '₹991.82 over the ₹5,000.00 allowance — nothing carries to next month.',
    })

    const january = await singleBudget(scopeA, '2026-01')
    expect(january).toMatchObject({
      periodKind: 'rollover',
      carryInMinor: 0,
      budgetMinor: 500_000,
      spentMinor: 0,
      remainingMinor: 500_000,
      carriesOutMinor: 500_000,
      status: 'ok',
      reason: '₹5,000.00 left of the ₹5,000.00 allowance (₹0.00 carried in).',
    })
  })

  test('health with a carry: allowance 15,000, 4,100 left, status ok (fixture 4)', async () => {
    const health = await category(scopeA, 'Health')
    await setBudget(
      scopeA,
      {
        categoryId: health,
        amount: '5000',
        periodKind: 'rollover',
        openingCarry: '10000',
        month: '2026-03',
      },
      NOW_MAR,
    )
    await addExpense(scopeA, health, '10900', '2026-03-12', NOW_MAR)

    const march = await singleBudget(scopeA, '2026-03')
    expect(march).toMatchObject({
      periodKind: 'rollover',
      // The wire carries both the fold's carry-in and the row's own knob.
      openingCarryMinor: 1_000_000,
      carryInMinor: 1_000_000,
      budgetMinor: 1_500_000,
      spentMinor: 1_090_000,
      remainingMinor: 410_000,
      status: 'ok',
      carriesOutMinor: 410_000,
      reason:
        '₹4,100.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in).',
    })
  })
})

describe('the backdated purchase falls through every reader (plan §Backdated edits)', () => {
  test('a January purchase lowers March carry-in on the month view, the insight card, the health score and the MCP summary', async () => {
    const travel = await category(scopeA, 'Travel')
    await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '5000',
        periodKind: 'rollover',
        month: '2026-01',
      },
      NOW_JAN,
    )
    await addExpense(scopeA, travel, '12000', '2026-03-09', NOW_MAR)
    expect(await singleBudget(scopeA, '2026-03')).toMatchObject({
      carryInMinor: 1_000_000,
      budgetMinor: 1_500_000,
    })

    // The health score reads the same status as the month view before…
    const discipline = async () =>
      (
        await healthScore(scopeA, { today: '2026-03-31', now: NOW_MAR })
      ).components.find((component) => component.id === 'budget-discipline')
    const before = await discipline()
    expect(before?.inputs).toEqual([
      { label: 'Budgets on track', value: '0' },
      { label: 'At limit', value: '0' },
      { label: 'Budgets in warning', value: '1' },
      { label: 'Over budget', value: '0' },
    ])

    // The backdated purchase, inserted through the transactions SERVICE with
    // "today" in March: nothing to invalidate by hand — the fold derives.
    await addExpense(scopeA, travel, '2000', '2026-01-17', NOW_MAR)

    // …the month view: carry-in falls by the 2,000, status UNCHANGED.
    const march = await singleBudget(scopeA, '2026-03')
    expect(march).toMatchObject({
      periodKind: 'rollover',
      carryInMinor: 800_000,
      budgetMinor: 1_300_000,
      baseMinor: 500_000,
      spentMinor: 1_200_000,
      remainingMinor: 100_000,
      carriesOutMinor: 100_000,
      status: 'warning',
      reason:
        '₹1,000.00 left of the ₹13,000.00 allowance (₹8,000.00 carried in) — 80 % or more used.',
    })

    // The insight card names the carried-in part of the allowance.
    const insights = await monthInsights(scopeA, {
      month: '2026-03',
      today: '2026-03-31',
    })
    const card = insights.cards.find(
      (entry) => entry.id === `budget-warning:${travel}:INR`,
    )
    expect(card).toMatchObject({
      severity: 'warning',
      title: 'Travel budget reached 80%',
    })
    expect(card?.body).toBe(
      "You've spent ₹12,000.00 of your ₹13,000.00 Travel budget allowance (₹8,000.00 carried in) — ₹1,000.00 left.",
    )

    // The health score's status is unchanged by the backdating…
    expect(await discipline()).toEqual(before)

    // …and the MCP summary carries the same figures with the period fields,
    // its text composed from the reason plus the carry-out fact.
    const summary = await getMcpDashboardSummary(
      scopeA,
      { month: '2026-03' },
      NOW_MAR,
    )
    expect(summary.budgets).toHaveLength(1)
    expect(summary.budgets[0]).toEqual({
      category: 'Travel',
      status: 'warning',
      currency: 'INR',
      budgetMinor: 1_300_000,
      budgetDisplay: '₹13,000.00',
      spentMinor: 1_200_000,
      spentDisplay: '₹12,000.00',
      remainingMinor: 100_000,
      remainingDisplay: '₹1,000.00',
      reason:
        '₹1,000.00 left of the ₹13,000.00 allowance (₹8,000.00 carried in) — 80 % or more used.',
      categoryIsFixed: false,
      periodKind: 'rollover',
      baseMinor: 500_000,
      baseDisplay: '₹5,000.00',
      carryInMinor: 800_000,
      carryInDisplay: '₹8,000.00',
      carryOutMinor: 100_000,
      carryOutDisplay: '₹1,000.00',
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
      monthlyFundingDisplay: null,
      text: '₹1,000.00 left of the ₹13,000.00 allowance (₹8,000.00 carried in) — 80 % or more used. ₹1,000.00 carries to next month.',
    })
  })
})

describe('history through setBudget: inheritance, switches and revisions', () => {
  test('an amount-only edit of a rollover row keeps the period and its cap (inheritance)', async () => {
    const travel = await category(scopeA, 'Travel')
    const created = await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '5000',
        periodKind: 'rollover',
        carryCap: '2000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    const edited = await setBudget(
      scopeA,
      { categoryId: travel, amount: '6000', month: '2026-06' },
      after(NOW_JUN),
    )
    expect(edited.id).toBe(created.id)

    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({
      id: created.id,
      periodKind: 'rollover',
      baseMinor: 600_000,
      budgetMinor: 600_000,
      carryCapMinor: 200_000, // the cap survived the amount-only edit
      // The cap clips what flows on: 6,000 unused capped at 2,000.
      carriesOutMinor: 200_000,
    })
  })

  test('a cap below the carry clips what each month passes on', async () => {
    const travel = await category(scopeA, 'Travel')
    await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '5000',
        periodKind: 'rollover',
        openingCarry: '10000',
        carryCap: '2000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({
      carryInMinor: 1_000_000,
      budgetMinor: 1_500_000,
      carriesOutMinor: 200_000, // min(15,000 unused, 2,000 cap)
    })
    const july = await singleBudget(scopeA, '2026-07')
    expect(july).toMatchObject({
      carryInMinor: 200_000, // only the capped amount arrived
      budgetMinor: 700_000,
    })
  })

  test('D5: a period switch with no explicit month lands on the NEXT month; a fresh run fabricates nothing', async () => {
    const food = await category(scopeA, 'Food')
    const juneRow = await setBudget(
      scopeA,
      { categoryId: food, amount: '2000' },
      NOW_JUN,
    )
    const switched = await setBudget(
      scopeA,
      { categoryId: food, amount: '3000', periodKind: 'rollover' },
      after(NOW_JUN),
    )
    expect(switched.id).not.toBe(juneRow.id)
    expect(switched.effectiveFrom).toBe('2026-07-01')

    // June keeps its monthly row — byte-identical monthly constants on the
    // wire (the FIN-01 December expectations stay pinned in the older suites).
    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({
      id: juneRow.id,
      periodKind: 'monthly',
      baseMinor: 200_000,
      budgetMinor: 200_000,
      carryInMinor: 0,
      carriesOutMinor: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
      openingCarryMinor: 0,
      carryCapMinor: null,
      status: 'ok',
      reason: '₹2,000.00 left of ₹2,000.00.',
    })

    // July starts a fresh run: the monthly months contribute nothing.
    const july = await singleBudget(scopeA, '2026-07')
    expect(july).toMatchObject({
      id: switched.id,
      periodKind: 'rollover',
      carryInMinor: 0,
      budgetMinor: 300_000,
      reason: '₹3,000.00 left of the ₹3,000.00 allowance (₹0.00 carried in).',
    })
  })

  test('D5: an explicit month wins — the switch applies to the current month', async () => {
    const food = await category(scopeA, 'Food')
    const juneRow = await setBudget(
      scopeA,
      { categoryId: food, amount: '2000' },
      NOW_JUN,
    )
    const switched = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '3000',
        periodKind: 'rollover',
        month: '2026-06',
      },
      after(NOW_JUN),
    )
    expect(switched.id).toBe(juneRow.id) // same month's row, updated in place
    expect(switched.effectiveFrom).toBe('2026-06-01')
    expect(await budgetRowCount()).toBe(1)
    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({ periodKind: 'rollover', baseMinor: 300_000 })
  })

  test('switching to a non-rollover period zeroes/nulls the carry settings; switching back starts a new run', async () => {
    const food = await category(scopeA, 'Food')
    const row = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'rollover',
        openingCarry: '1000',
        carryCap: '2000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    const monthly = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'monthly',
        month: '2026-06',
      },
      after(NOW_JUN),
    )
    expect(monthly.id).toBe(row.id)
    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({
      periodKind: 'monthly',
      openingCarryMinor: 0,
      carryCapMinor: null,
      carryInMinor: 0,
      carriesOutMinor: null,
    })

    // Back to rollover from July: a NEW run with zero opening carry — the
    // monthly months in between are never retroactively folded in.
    const again = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'rollover',
        month: '2026-07',
      },
      after(NOW_JUN, 2),
    )
    expect(again.id).not.toBe(row.id)
    const july = await singleBudget(scopeA, '2026-07')
    expect(july).toMatchObject({ carryInMinor: 0, budgetMinor: 500_000 })
  })

  test('revisions record periodKind, openingCarryMinor and carryCapMinor diffs', async () => {
    const food = await category(scopeA, 'Food')
    const row = await setBudget(
      scopeA,
      { categoryId: food, amount: '2000' },
      NOW_JUN,
    )
    await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '3000',
        periodKind: 'rollover',
        openingCarry: '1000',
        carryCap: '2000',
        month: '2026-06',
      },
      after(NOW_JUN),
    )
    await setBudget(
      scopeA,
      { categoryId: food, amount: '3500', month: '2026-06' },
      after(NOW_JUN, 2),
    )
    const revisions = await listBudgetRevisions(scopeA, { id: row.id })
    expect(revisions.map((revision) => revision.action)).toEqual([
      'update',
      'update',
      'create',
    ])
    // The amount-only edit diffs ONLY the amount — the inherited period
    // settings were equal and record nothing.
    expect(revisions[0]?.diff).toEqual({
      amountMinor: { before: 300_000, after: 350_000 },
    })
    expect(revisions[1]?.diff).toEqual({
      amountMinor: { before: 200_000, after: 300_000 },
      periodKind: { before: 'monthly', after: 'rollover' },
      openingCarryMinor: { before: 0, after: 100_000 },
      carryCapMinor: { before: null, after: 200_000 },
    })
    expect(revisions[2]?.diff).toEqual({
      categoryId: { before: null, after: food },
      amountMinor: { before: null, after: 200_000 },
      currency: { before: null, after: 'INR' },
      effectiveFrom: { before: null, after: '2026-06-01' },
      periodKind: { before: null, after: 'monthly' },
      openingCarryMinor: { before: null, after: 0 },
      carryCapMinor: { before: null, after: null },
    })
  })

  test('Trash restore keeps the period fields so the restored row resumes its run', async () => {
    const food = await category(scopeA, 'Food')
    const row = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'rollover',
        openingCarry: '1000',
        carryCap: '8000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    await removeBudget(scopeA, { categoryId: food }, after(NOW_JUN))
    expect(
      (await listForMonth(scopeA, { month: '2026-06' })).budgets,
    ).toHaveLength(0)

    const restored = await restoreBudget(
      scopeA,
      { id: row.id },
      after(NOW_JUN, 2),
    )
    expect(restored).toMatchObject({
      id: row.id,
      amountMinor: 500_000,
      archivedAt: null,
    })

    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({
      id: row.id,
      periodKind: 'rollover',
      openingCarryMinor: 100_000,
      carryCapMinor: 800_000,
      carryInMinor: 100_000,
      budgetMinor: 600_000,
    })
    const actions = (await listBudgetRevisions(scopeA, { id: row.id })).map(
      (revision) => revision.action,
    )
    expect(actions).toEqual(['restore', 'delete', 'create'])
  })
})

describe('validation refusals (plan §Service rules)', () => {
  test('an opening carry on a CONTINUING run is refused: the month before is already rollover', async () => {
    const food = await category(scopeA, 'Food')
    await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'rollover',
        month: '2026-06',
      },
      NOW_JUN,
    )
    // No explicit periodKind: the request inherits rollover from June's row,
    // so July continues the run and cannot re-open a carry.
    const error = await appErrorOf(
      setBudget(
        scopeA,
        {
          categoryId: food,
          amount: '5000',
          openingCarry: '1000',
          month: '2026-07',
        },
        NOW_JUN,
      ),
    )
    expect(error.code).toBe('VALIDATION')
    expect(error.fieldErrors?.openingCarry).toBeTruthy()
    expect(await budgetRowCount()).toBe(1) // nothing was written
  })

  test('an opening carry on a non-rollover row is refused', async () => {
    const food = await category(scopeA, 'Food')
    for (const periodKind of ['monthly', 'annual'] as const) {
      const error = await appErrorOf(
        setBudget(
          scopeA,
          {
            categoryId: food,
            amount: '5000',
            periodKind,
            openingCarry: '500',
            month: '2026-06',
          },
          NOW_JUN,
        ),
      )
      expect(error.code, periodKind).toBe('VALIDATION')
      expect(error.fieldErrors?.openingCarry, periodKind).toBeTruthy()
    }
    expect(await budgetRowCount()).toBe(0)
  })

  test('a carry cap on a non-rollover row is refused', async () => {
    const food = await category(scopeA, 'Food')
    for (const periodKind of ['monthly', 'annual'] as const) {
      const error = await appErrorOf(
        setBudget(
          scopeA,
          {
            categoryId: food,
            amount: '5000',
            periodKind,
            carryCap: '1000',
            month: '2026-06',
          },
          NOW_JUN,
        ),
      )
      expect(error.code, periodKind).toBe('VALIDATION')
      expect(error.fieldErrors?.carryCap, periodKind).toBeTruthy()
    }
    expect(await budgetRowCount()).toBe(0)
  })

  test('carryCap: null explicitly CLEARS the cap; an identical clear is a no-op', async () => {
    const food = await category(scopeA, 'Food')
    const row = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'rollover',
        carryCap: '2000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    const cleared = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000', carryCap: null, month: '2026-06' },
      after(NOW_JUN),
    )
    expect(cleared.id).toBe(row.id)
    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({
      periodKind: 'rollover',
      carryCapMinor: null,
      // Uncapped again: the whole unused allowance flows on.
      carriesOutMinor: 500_000,
    })
    // Newest first: [0] is the clear's update, [1] the original create.
    const revisions = await listBudgetRevisions(scopeA, { id: row.id })
    expect(revisions.map((revision) => revision.action)).toEqual([
      'update',
      'create',
    ])
    expect(revisions[0]?.diff).toEqual({
      carryCapMinor: { before: 200_000, after: null },
    })

    // Clearing an already-absent cap with everything else unchanged writes
    // nothing (the no-op short-circuit compares the period fields too).
    const again = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000', carryCap: null, month: '2026-06' },
      after(NOW_JUN, 2),
    )
    expect(again).toEqual(cleared)
    expect(await listBudgetRevisions(scopeA, { id: row.id })).toHaveLength(2)
  })
})

describe('annual budgets (D6)', () => {
  test('an annual row counts year-to-date spend from 1 January even when created later', async () => {
    const travel = await category(scopeA, 'Travel')
    // January's and February's spend exists BEFORE the row does.
    await addExpense(scopeA, travel, '12000', '2026-01-21', NOW_MAR)
    await addExpense(scopeA, travel, '8000', '2026-02-14', NOW_MAR)
    await addExpense(scopeA, travel, '5000', '2026-03-05', NOW_MAR)
    const row = await setBudget(
      scopeA,
      {
        categoryId: travel,
        amount: '60000',
        periodKind: 'annual',
        month: '2026-03',
      },
      NOW_MAR,
    )
    expect(row.effectiveFrom).toBe('2026-03-01')

    // Months before the row existed are not budgeted by it…
    expect(
      (await listForMonth(scopeA, { month: '2026-02' })).budgets,
    ).toHaveLength(0)
    // …but March's year-to-date includes them, so the year cannot read
    // on-track while January and February already blew the pace (D6).
    const march = await singleBudget(scopeA, '2026-03')
    expect(march).toMatchObject({
      periodKind: 'annual',
      baseMinor: 6_000_000,
      budgetMinor: 6_000_000,
      carryInMinor: 0,
      spentMinor: 2_500_000, // Jan + Feb + Mar, in paise
      remainingMinor: 3_500_000,
      carriesOutMinor: null,
      annualMonthsElapsed: 3,
      monthlyFundingMinor: 500_000,
      status: 'ok',
      reason: '₹35,000.00 left of the ₹60,000.00 annual budget (year to date).',
    })
  })

  test('monthlyFunding is the limit ÷ 12 rounded to the paisa; December reads 12 of 12 elapsed', async () => {
    const small = await category(scopeA, 'Small')
    await setBudget(
      scopeA,
      {
        categoryId: small,
        amount: '100',
        periodKind: 'annual',
        month: '2025-12',
      },
      NOW_DEC,
    )
    const december = await singleBudget(scopeA, '2025-12')
    expect(december).toMatchObject({
      periodKind: 'annual',
      baseMinor: 10_000,
      budgetMinor: 10_000,
      spentMinor: 0,
      annualMonthsElapsed: 12,
      // 10,000 ÷ 12 = 833.33… → 833 paise, rounded once, never a float.
      monthlyFundingMinor: 833,
      carriesOutMinor: null,
    })
  })

  test('switching to annual defaults to NEXT January (D6) — even mid-year; December keeps its monthly row', async () => {
    const food = await category(scopeA, 'Food')
    // A MARCH switch proves the rule beyond the December coincidence (where
    // "next month" happens to be January): an omitted month must land on the
    // first January strictly after now, never on April of the same year.
    const marchRow = await setBudget(
      scopeA,
      { categoryId: food, amount: '2000' },
      NOW_MAR,
    )
    const annual = await setBudget(
      scopeA,
      { categoryId: food, amount: '60000', periodKind: 'annual' },
      after(NOW_MAR),
    )
    expect(annual.effectiveFrom).toBe('2027-01-01')

    // D5 still governs a non-annual switch: December's monthly switch with
    // no explicit month lands on the next month, which there IS January.
    const decemberRow = await setBudget(
      scopeA,
      { categoryId: food, amount: '2000' },
      NOW_DEC,
    )
    const rollover = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000', periodKind: 'rollover' },
      after(NOW_DEC),
    )
    expect(rollover.effectiveFrom).toBe('2026-01-01')
    expect(rollover.id).not.toBe(decemberRow.id)

    const march = await singleBudget(scopeA, '2026-03')
    expect(march).toMatchObject({
      id: marchRow.id,
      periodKind: 'monthly',
    })
    const january = await singleBudget(scopeA, '2027-01')
    expect(january).toMatchObject({
      id: annual.id,
      periodKind: 'annual',
      annualMonthsElapsed: 1,
      spentMinor: 0,
    })
  })
})

describe('archived rows and the run they governed (ADR-0015)', () => {
  test('an archived row stops governing — nothing carries across the gap it opens', async () => {
    const food = await category(scopeA, 'Food')
    await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'rollover',
        openingCarry: '1000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    await removeBudget(scopeA, { categoryId: food }, after(NOW_JUN))
    expect(
      (await listForMonth(scopeA, { month: '2026-06' })).budgets,
    ).toHaveLength(0)
    expect(
      (await listForMonth(scopeA, { month: '2026-07' })).budgets,
    ).toHaveLength(0)

    // A new rollover row in July starts a FRESH run: the archived June row
    // (with its 6,000 of unspent allowance) feeds nothing.
    const julyRow = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '4000',
        periodKind: 'rollover',
        month: '2026-07',
      },
      after(NOW_JUN, 2),
    )
    const july = await singleBudget(scopeA, '2026-07')
    expect(july).toMatchObject({
      id: julyRow.id,
      carryInMinor: 0,
      budgetMinor: 400_000,
    })
  })

  test('a re-set after a remove RESTORES the run with its period settings', async () => {
    const food = await category(scopeA, 'Food')
    const row = await setBudget(
      scopeA,
      {
        categoryId: food,
        amount: '5000',
        periodKind: 'rollover',
        openingCarry: '1000',
        carryCap: '8000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    await removeBudget(scopeA, { categoryId: food }, after(NOW_JUN))
    // The re-set sends only the amount: the archived row's period settings
    // are inherited back (the restore branch of setBudget).
    const reset = await setBudget(
      scopeA,
      { categoryId: food, amount: '5000', month: '2026-06' },
      after(NOW_JUN, 2),
    )
    expect(reset.id).toBe(row.id)
    expect(reset.archivedAt).toBeNull()

    const june = await singleBudget(scopeA, '2026-06')
    expect(june).toMatchObject({
      id: row.id,
      periodKind: 'rollover',
      openingCarryMinor: 100_000,
      carryCapMinor: 800_000,
      carryInMinor: 100_000,
      budgetMinor: 600_000,
    })
    // And the months after continue the resumed run.
    const july = await singleBudget(scopeA, '2026-07')
    expect(july).toMatchObject({
      id: row.id,
      carryInMinor: 600_000,
      budgetMinor: 1_100_000,
    })
    expect(
      (await listBudgetRevisions(scopeA, { id: row.id })).map(
        (revision) => revision.action,
      ),
    ).toEqual(['restore', 'delete', 'create'])
  })
})

describe('two-user isolation (ADR-0004)', () => {
  test("user B can never read, fold or restore user A's rollover rows or history", async () => {
    const foodA = await category(scopeA, 'Food A')
    const rowA = await setBudget(
      scopeA,
      {
        categoryId: foodA,
        amount: '5000',
        periodKind: 'rollover',
        openingCarry: '1000',
        carryCap: '2000',
        month: '2026-06',
      },
      NOW_JUN,
    )
    await addExpense(scopeA, foodA, '6000', '2026-06-02', NOW_JUN)

    // B's month view carries none of A's rows, folds or coverage.
    const viewB = await listForMonth(scopeB, { month: '2026-06' })
    expect(viewB.budgets).toHaveLength(0)
    expect(viewB.unbudgeted).toHaveLength(0)
    expect(viewB.coverage).toEqual([])

    // B's own rollover budget folds only B's rows: A's carry never leaks in.
    const foodB = await category(scopeB, 'Food B')
    const rowB = await setBudget(
      scopeB,
      {
        categoryId: foodB,
        amount: '1000',
        periodKind: 'rollover',
        month: '2026-06',
      },
      NOW_JUN,
    )
    const juneB = await singleBudget(scopeB, '2026-06')
    expect(juneB).toMatchObject({
      id: rowB.id,
      periodKind: 'rollover',
      carryInMinor: 0,
      budgetMinor: 100_000,
    })

    // Every seam refuses B on A's ids — never a leak (NOT_FOUND, []).
    const remove = await appErrorOf(
      removeBudget(scopeB, { categoryId: foodA }, NOW_JUN),
    )
    expect(remove.code).toBe('NOT_FOUND')
    const restore = await appErrorOf(
      restoreBudget(scopeB, { id: rowA.id }, NOW_JUN),
    )
    expect(restore.code).toBe('NOT_FOUND')
    const set = await appErrorOf(
      setBudget(
        scopeB,
        { categoryId: foodA, amount: '100', periodKind: 'rollover' },
        NOW_JUN,
      ),
    )
    expect(set.code).toBe('NOT_FOUND')
    expect(await listBudgetRevisions(scopeB, { id: rowA.id })).toEqual([])

    // A's run is untouched by every attempt.
    const juneA = await singleBudget(scopeA, '2026-06')
    expect(juneA).toMatchObject({
      id: rowA.id,
      periodKind: 'rollover',
      carryInMinor: 100_000,
      carryCapMinor: 200_000,
      spentMinor: 600_000,
    })
  })
})
