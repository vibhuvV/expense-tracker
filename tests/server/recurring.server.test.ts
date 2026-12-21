/**
 * Recurring materialiser against a real PostgreSQL (task 4.3, ADR-0007/0008,
 * Architecture §6): ledger idempotency, the transaction snapshot, revision
 * writes, the day stamp, failure isolation, two-user isolation, the rule
 * window (pause / cancel / inclusive end_date / generate_from_date), and no
 * regeneration of soft-deleted transactions or trashed rules.
 *
 * `now` is injected into every call — no clock mocking (ADR-0006). Users'
 * time_zone is the column default (Asia/Kolkata): NOW is the IST afternoon
 * of 2026-07-15, TOMORROW of 2026-07-16.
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
  entityRevisions,
  recurringOccurrences,
  recurringRules,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import {
  createCategory,
  updateCategory,
  archiveCategory,
} from '../../src/features/categories/server/service'
import {
  createTransaction,
  listTransactions,
  softDeleteTransaction,
} from '../../src/features/transactions/server/service'
import * as txnRepo from '../../src/features/transactions/server/repo'
import {
  materializeForAllUsers,
  materializeForUser,
} from '../../src/features/recurring/server/materialize'
import { AppError } from '../../src/lib/errors'
import {
  cancelRule,
  createRule,
  deleteRule,
  getRule,
  getRuleDraftFromTransaction,
  listRules,
  pauseRule,
  resumeRule,
  updateRule,
} from '../../src/features/recurring/server/service'
import { upcomingBills } from '../../src/features/recurring/server/upcoming'
import { calendarMonth } from '../../src/features/recurring/server/queries'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')
const TOMORROW = new Date('2026-07-16T10:30:00.000Z')
const TODAY = '2026-07-15'
/** TODAY + 29 days: the last day of the upcoming window (AC6.1). */
const WINDOW_END = '2026-08-13'

async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

/** Rule fixture with sensible past-due defaults; explicit overrides win. */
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
      title: 'Rent',
      amountMinor: 2_400_000, // ₹24,000.00 in paise (ADR-0005)
      currency: 'INR',
      categoryId,
      frequency: 'monthly',
      startDate: '2026-05-10',
      generateFromDate: '2026-05-10',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    })
    .returning({ id: recurringRules.id })
  if (!row) throw new Error('rule insert returned no row')
  return row.id
}

/** Live transactions of one rule, dates ascending. */
async function ruleTransactions(ruleId: string) {
  const rows = await db
    .select({ id: transactionsTable.id, date: transactionsTable.date })
    .from(transactionsTable)
    .where(eq(transactionsTable.recurringRuleId, ruleId))
  return rows.sort((a, b) => (a.date < b.date ? -1 : 1))
}

async function ruleLedger(ruleId: string) {
  const rows = await db
    .select({
      dueDate: recurringOccurrences.dueDate,
      transactionId: recurringOccurrences.transactionId,
    })
    .from(recurringOccurrences)
    .where(eq(recurringOccurrences.ruleId, ruleId))
  return rows.sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope
let expenseA: string
let expenseB: string

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('recurring-a@example.test', 'User A')
  userB = await insertUser('recurring-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  expenseA = (
    await createCategory(
      scopeA,
      { name: 'Rent', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
  ).id
  expenseB = (
    await createCategory(
      scopeB,
      { name: 'Rent', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
  ).id
})

describe('idempotency (AC5.3, ADR-0007)', () => {
  test('several past-due occurrences post once; the second run posts nothing', async () => {
    const ruleId = await insertRule(scopeA, expenseA)

    const first = await materializeForUser(scopeA, NOW)
    expect(first).toEqual({
      rulesProcessed: 1,
      transactionsCreated: 3,
      failedRules: 0,
      skipped: false,
    })
    // Months 05-10, 06-10, 07-10 are due by 2026-07-15; 08-10 is not.
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      '2026-05-10',
      '2026-06-10',
      '2026-07-10',
    ])
    expect(await ruleLedger(ruleId)).toHaveLength(3)

    const second = await materializeForUser(scopeA, NOW)
    expect(second.skipped).toBe(true)
    expect(second.transactionsCreated).toBe(0)
    // The ledger and the posted transactions are stable across re-runs.
    expect(await ruleLedger(ruleId)).toHaveLength(3)
    expect(await ruleTransactions(ruleId)).toHaveLength(3)
  })
})

describe('generated transaction snapshot (AC5.6)', () => {
  test('is a snapshot of the rule with recurring ids, label and a create revision', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      title: 'Gym membership',
      notes: 'monthly debit',
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
    })

    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(1)

    const [ledgerRow] = await db
      .select()
      .from(recurringOccurrences)
      .where(eq(recurringOccurrences.ruleId, ruleId))
    if (!ledgerRow) throw new Error('no ledger row was created')
    expect(ledgerRow.dueDate).toBe('2026-07-01')
    expect(ledgerRow.amountMinor).toBe(2_400_000)
    expect(ledgerRow.currency).toBe('INR')

    const [txn] = await db
      .select()
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringOccurrenceId, ledgerRow.id))
    if (!txn) throw new Error('no transaction was posted for the occurrence')
    expect(txn).toMatchObject({
      kind: 'expense',
      amountMinor: 2_400_000,
      currency: 'INR',
      date: '2026-07-01',
      categoryId: expenseA,
      notes: 'from rule “Gym membership” — monthly debit',
      recurringRuleId: ruleId,
      recurringOccurrenceId: ledgerRow.id,
      deletedAt: null,
    })
    expect(ledgerRow.transactionId).toBe(txn.id)

    // The revision reads like every other created transaction (ADR-0015).
    const [revision] = await db
      .select()
      .from(entityRevisions)
      .where(eq(entityRevisions.entityId, txn.id))
    if (!revision) throw new Error('no create revision was written')
    expect(revision).toMatchObject({
      entityType: 'transaction',
      entityId: txn.id,
      action: 'create',
    })
    expect(revision.diff).toMatchObject({
      amountMinor: { before: null, after: 2_400_000 },
      date: { before: null, after: '2026-07-01' },
    })
  })

  test('without rule notes the label is just "from rule ‹title›"', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
    })
    await materializeForUser(scopeA, NOW)
    const rows = await db
      .select({ notes: transactionsTable.notes })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    expect(rows[0]?.notes).toBe('from rule “Rent”')
  })

  test('rule and occurrence ids on a generated transaction refer to the SAME rule (finding 3)', async () => {
    await insertRule(scopeA, expenseA) // monthly, 3 dues
    await insertRule(scopeA, expenseA, {
      title: 'Broadband',
      amountMinor: 79_900,
      frequency: 'weekly',
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
    })
    await materializeForUser(scopeA, NOW)

    const txns = await db
      .select({
        recurringRuleId: transactionsTable.recurringRuleId,
        recurringOccurrenceId: transactionsTable.recurringOccurrenceId,
      })
      .from(transactionsTable)
      .where(eq(transactionsTable.userId, userA))
    expect(txns.length).toBeGreaterThanOrEqual(4)
    const occurrences = await db
      .select({
        id: recurringOccurrences.id,
        ruleId: recurringOccurrences.ruleId,
      })
      .from(recurringOccurrences)
      .where(eq(recurringOccurrences.userId, userA))
    const ruleOfOccurrence = new Map(
      occurrences.map((row) => [row.id, row.ruleId]),
    )
    for (const txn of txns) {
      expect(txn.recurringRuleId).not.toBeNull()
      expect(txn.recurringOccurrenceId).not.toBeNull()
      expect(ruleOfOccurrence.get(txn.recurringOccurrenceId ?? '')).toBe(
        txn.recurringRuleId,
      )
    }
  })
})

describe('day stamp (Architecture §6)', () => {
  test('the same-instant re-run skips; the next day runs again', async () => {
    // Weekly anchor 2026-07-09: [07-09] due by the 15th, [07-09, 07-16] by the 16th.
    const ruleId = await insertRule(scopeA, expenseA, {
      frequency: 'weekly',
      startDate: '2026-07-09',
      generateFromDate: '2026-07-09',
    })

    const first = await materializeForUser(scopeA, NOW)
    expect(first).toMatchObject({ transactionsCreated: 1, skipped: false })

    const again = await materializeForUser(scopeA, NOW)
    expect(again.skipped).toBe(true)
    expect(again.transactionsCreated).toBe(0)

    const nextDay = await materializeForUser(scopeA, TOMORROW)
    expect(nextDay.skipped).toBe(false)
    expect(nextDay.transactionsCreated).toBe(1)
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      '2026-07-09',
      '2026-07-16',
    ])
    const [user] = await db
      .select({ stamp: users.lastRecurringRunOn })
      .from(users)
      .where(eq(users.id, userA))
    if (!user) throw new Error('user row missing')
    expect(user.stamp).toBe('2026-07-16')
  })
})

describe('failure isolation (Architecture §6)', () => {
  test('a failing rule is counted and skipped; other rules post and the stamp is set', async () => {
    const goodRule = await insertRule(scopeA, expenseA, {
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
    })
    const badRule = await insertRule(scopeA, expenseA, {
      title: 'Broken rule',
      startDate: '2026-07-02',
      generateFromDate: '2026-07-02',
    })

    // Monkey-patch the repo seam (the DB alone cannot fail one rule: the
    // composite foreign keys and checks make every bad state unwritable).
    const original = txnRepo.insertTransaction
    const spy = vi
      .spyOn(txnRepo, 'insertTransaction')
      .mockImplementation(async (scope, values, tx) => {
        if (values.recurringRuleId === badRule) {
          throw new Error('injected failure')
        }
        return original(scope, values, tx)
      })
    let result
    try {
      result = await materializeForUser(scopeA, NOW)
    } finally {
      spy.mockRestore()
    }
    expect(result).toMatchObject({
      rulesProcessed: 2,
      transactionsCreated: 1,
      failedRules: 1,
      skipped: false,
    })
    // The good rule posted; the failed rule left NO ledger row (rolled back).
    expect((await ruleTransactions(goodRule)).map((row) => row.date)).toEqual([
      '2026-07-01',
    ])
    expect(await ruleLedger(badRule)).toHaveLength(0)
    // The run still happened: the day stamp is set despite the failure.
    const [user] = await db
      .select({ stamp: users.lastRecurringRunOn })
      .from(users)
      .where(eq(users.id, userA))
    if (!user) throw new Error('user row missing')
    expect(user.stamp).toBe(TODAY)
  })
})

describe('two-user isolation (ADR-0004)', () => {
  test("user A's run never creates rows for user B, and vice versa", async () => {
    await insertRule(scopeA, expenseA)
    await insertRule(scopeB, expenseB)

    const resultA = await materializeForUser(scopeA, NOW)
    expect(resultA).toMatchObject({ rulesProcessed: 1, transactionsCreated: 3 })
    const ledgerB = await db
      .select()
      .from(recurringOccurrences)
      .where(eq(recurringOccurrences.userId, userB))
    const txnsB = await db
      .select()
      .from(transactionsTable)
      .where(eq(transactionsTable.userId, userB))
    expect(ledgerB).toHaveLength(0)
    expect(txnsB).toHaveLength(0)
    // B's stamp is not set by A's run.
    const [userBRow] = await db
      .select({ stamp: users.lastRecurringRunOn })
      .from(users)
      .where(eq(users.id, userB))
    if (!userBRow) throw new Error('user B row missing')
    expect(userBRow.stamp).toBeNull()

    const resultB = await materializeForUser(scopeB, NOW)
    expect(resultB).toMatchObject({ transactionsCreated: 3 })
    const txnsA = await db
      .select()
      .from(transactionsTable)
      .where(eq(transactionsTable.userId, userA))
    expect(txnsA).toHaveLength(3)
  })
})

describe('rule window (AC5.5, AC5.7)', () => {
  test('paused and cancelled rules generate nothing', async () => {
    const paused = await insertRule(scopeA, expenseA, { status: 'paused' })
    const cancelled = await insertRule(scopeA, expenseA, {
      status: 'cancelled',
      cancelledOn: '2026-06-01',
    })
    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(0)
    expect(await ruleLedger(paused)).toHaveLength(0)
    expect(await ruleLedger(cancelled)).toHaveLength(0)
  })

  test('a soft-deleted (trashed) rule generates nothing (finding 5)', async () => {
    const ruleId = await insertRule(scopeA, expenseA)
    // Trash keeps status='active' — only deleted_at marks it gone.
    await db
      .update(recurringRules)
      .set({ deletedAt: NOW })
      .where(eq(recurringRules.id, ruleId))

    const result = await materializeForUser(scopeA, NOW)
    expect(result.rulesProcessed).toBe(0)
    expect(result.transactionsCreated).toBe(0)
    expect(await ruleLedger(ruleId)).toHaveLength(0)
  })

  test('end_date is inclusive', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      startDate: '2026-01-15',
      generateFromDate: '2026-01-15',
      endDate: '2026-06-15',
    })
    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(6)
    const dates = (await ruleTransactions(ruleId)).map((row) => row.date)
    expect(dates).toEqual([
      '2026-01-15',
      '2026-02-15',
      '2026-03-15',
      '2026-04-15',
      '2026-05-15',
      '2026-06-15',
    ])
  })

  test('generate_from_date prevents backfill before it (AC5.7)', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      startDate: '2026-01-10',
      generateFromDate: '2026-06-10',
    })
    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(2)
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      '2026-06-10',
      '2026-07-10',
    ])
  })
})

describe('day stamp reset on rule-set changes (AC5.2, AC5.5, ADR-0008)', () => {
  async function setStamp(day: string) {
    await db
      .update(users)
      .set({ lastRecurringRunOn: day })
      .where(eq(users.id, userA))
  }

  async function stampOf(): Promise<string | null> {
    const [row] = await db
      .select({ stamp: users.lastRecurringRunOn })
      .from(users)
      .where(eq(users.id, userA))
    return row?.stamp ?? null
  }

  test('createRule starting today clears the stamp, posts on the next run, and stays idempotent', async () => {
    await setStamp(TODAY) // the user's first request of the day already ran
    const dto = await createRuleFixture(scopeA) // monthly, anchored on the 15th
    expect(await stampOf()).toBeNull()

    // The very next request (same `now`) posts today's occurrence (AC5.2).
    const run = await materializeForUser(scopeA, NOW)
    expect(run).toMatchObject({ skipped: false, transactionsCreated: 1 })
    expect((await ruleTransactions(dto.id)).map((r) => r.date)).toEqual([TODAY])

    // A further same-day run is skipped; the ledger stays at one row.
    const again = await materializeForUser(scopeA, NOW)
    expect(again).toMatchObject({ skipped: true, transactionsCreated: 0 })
    expect(await ruleLedger(dto.id)).toHaveLength(1)
  })

  test('resumeRule clears the stamp; the resumed rule posts today', async () => {
    const dto = await createRuleFixture(scopeA)
    await pauseRule(scopeA, { id: dto.id }, NOW)
    await setStamp(TODAY)
    await resumeRule(scopeA, { id: dto.id }, NOW)
    expect(await stampOf()).toBeNull()

    const run = await materializeForUser(scopeA, NOW)
    expect(run).toMatchObject({ transactionsCreated: 1 })
    expect((await ruleTransactions(dto.id)).map((r) => r.date)).toEqual([TODAY])
    expect(await ruleLedger(dto.id)).toHaveLength(1)
  })

  test('amount-only update keeps the stamp; frequency and endDate edits clear it', async () => {
    // Amount edits cannot create or move occurrences: the stamp stays.
    const amountOnly = await createRuleFixture(scopeA, {
      title: 'AmountOnly',
      startDate: '2026-09-01',
    })
    await setStamp(TODAY)
    await updateRule(scopeA, { id: amountOnly.id, amountMinor: 9_999_999 }, NOW)
    expect(await stampOf()).toBe(TODAY)

    // A frequency edit can move today's occurrence: the stamp clears.
    const scheduleEdit = await createRuleFixture(scopeA, {
      title: 'ScheduleEdit',
      startDate: '2026-09-01',
    })
    await setStamp(TODAY)
    await updateRule(scopeA, { id: scheduleEdit.id, frequency: 'weekly' }, NOW)
    expect(await stampOf()).toBeNull()

    // An endDate edit can end a run early: the stamp clears too.
    const ending = await createRuleFixture(scopeA, {
      title: 'Ending',
      startDate: '2026-09-01',
      endDate: '2026-12-31',
    })
    await setStamp(TODAY)
    await updateRule(scopeA, { id: ending.id, endDate: '2026-09-15' }, NOW)
    expect(await stampOf()).toBeNull()
  })
})

describe('soft-deleted generated transaction (AC5.6, ADR-0007)', () => {
  test('is not regenerated; its ledger row remains', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      frequency: 'weekly',
      startDate: '2026-07-09',
      generateFromDate: '2026-07-09',
    })
    await materializeForUser(scopeA, NOW)
    const [first] = await ruleTransactions(ruleId)
    if (!first) throw new Error('first run created no transaction')

    await softDeleteTransaction(scopeA, { id: first.id }, NOW)
    const next = await materializeForUser(scopeA, TOMORROW)
    // Only the NEW due date (07-16) posts; 07-09 is not recreated.
    expect(next.transactionsCreated).toBe(1)
    const all = await ruleTransactions(ruleId)
    expect(all).toHaveLength(2)
    expect(all.filter((row) => row.date === '2026-07-09')).toHaveLength(1)

    const ledger = await ruleLedger(ruleId)
    expect(ledger).toHaveLength(2)
    const july9 = ledger.find((row) => row.dueDate === '2026-07-09')
    expect(july9?.transactionId).toBe(first.id)
  })
})

/* ------------------------------------------------------------------ *
 * Task 4.4 — the rules service. `now` is injected everywhere; TODAY is
 * 2026-07-15 in the users' Asia/Kolkata default zone.
 * ------------------------------------------------------------------ */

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

/** Rule creation through the service with explicit, test-friendly defaults. */
function createRuleFixture(
  scope: Scope,
  overrides: Record<string, unknown> = {},
) {
  return createRule(
    scope,
    {
      kind: 'expense',
      title: 'Rent',
      amountMinor: 2_400_000, // ₹24,000.00
      categoryId: scope === scopeA ? expenseA : expenseB,
      frequency: 'monthly',
      startDate: '2026-06-15', // monthly, anchored on today's day
      ...overrides,
    },
    NOW,
  )
}

async function ruleRow(ruleId: string) {
  const [row] = await db
    .select()
    .from(recurringRules)
    .where(eq(recurringRules.id, ruleId))
  if (!row) throw new Error('rule row missing')
  return row
}

async function ruleRevisionCount(ruleId: string): Promise<number> {
  const rows = await db
    .select({ id: entityRevisions.id })
    .from(entityRevisions)
    .where(eq(entityRevisions.entityId, ruleId))
  return rows.length
}

/** Newest revision for a rule (mutations append after the create row). */
async function revisionByAction(ruleId: string, action: string) {
  const rows = await db
    .select()
    .from(entityRevisions)
    .where(eq(entityRevisions.entityId, ruleId))
  const row = rows.find((revision) => revision.action === action)
  if (!row) throw new Error(`no ${action} revision was written`)
  return row
}

describe('rules service: create (AC5.1, AC5.7)', () => {
  test('generate_from_date is max(start_date, today); a past start never backfills', async () => {
    const dto = await createRuleFixture(scopeA)
    expect(dto).toMatchObject({
      kind: 'expense',
      title: 'Rent',
      amountMinor: 2_400_000,
      currency: 'INR',
      frequency: 'monthly',
      startDate: '2026-06-15',
      status: 'active',
      nextDueDate: TODAY, // monthly, anchored on the 15th
      occurrenceCount: 0,
      // [today, today+1yr): 12 occurrences of ₹24,000 (AC5.8).
      yearlyCostMinor: 28_800_000,
    })

    const row = await ruleRow(dto.id)
    // start_date is in the past, but generation starts TODAY (no backfill).
    expect(row.generateFromDate).toBe(TODAY)

    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(1)
    // The 06-15 occurrence is history — it must NOT be recreated.
    expect((await ruleTransactions(dto.id)).map((r) => r.date)).toEqual([
      '2026-07-15',
    ])
  })

  test('a future start_date moves generate_from_date with it', async () => {
    const dto = await createRuleFixture(scopeA, { startDate: '2026-09-01' })
    const row = await ruleRow(dto.id)
    expect(row.startDate).toBe('2026-09-01')
    expect(row.generateFromDate).toBe('2026-09-01')
    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(0)
  })

  test('start_date defaults to today', async () => {
    const dto = await createRuleFixture(scopeA, { startDate: undefined })
    const row = await ruleRow(dto.id)
    expect(row.startDate).toBe(TODAY)
    expect(row.generateFromDate).toBe(TODAY)
  })

  test('a wrong-kind category is rejected', async () => {
    const income = await createCategory(
      scopeA,
      { name: 'Salary', kind: 'income', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
    const error = await appErrorOf(
      createRuleFixture(scopeA, { categoryId: income.id }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.categoryId).toBeDefined()
  })

  test('an archived category is rejected', async () => {
    const archived = await createCategory(
      scopeA,
      { name: 'Archived', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
    await archiveCategory(scopeA, { id: archived.id }, NOW)
    const error = await appErrorOf(
      createRuleFixture(scopeA, { categoryId: archived.id }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
  })

  test("another user's category is a 404", async () => {
    const error = await appErrorOf(
      createRuleFixture(scopeA, { categoryId: expenseB }),
    )
    expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  test('end_date before start_date is rejected', async () => {
    const error = await appErrorOf(
      createRuleFixture(scopeA, { endDate: '2026-01-01' }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.endDate).toBeDefined()
  })

  test('a zero amount is rejected by schema and service invariant', async () => {
    const error = await appErrorOf(
      createRuleFixture(scopeA, { amountMinor: 0 }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.amountMinor).toBeDefined()
  })

  test('writes a create revision (ADR-0015)', async () => {
    const dto = await createRuleFixture(scopeA)
    const [revision] = await db
      .select()
      .from(entityRevisions)
      .where(eq(entityRevisions.entityId, dto.id))
    if (!revision) throw new Error('no create revision was written')
    expect(revision).toMatchObject({
      entityType: 'recurring_rule',
      entityId: dto.id,
      action: 'create',
    })
    expect(revision.diff).toMatchObject({
      title: { before: null, after: 'Rent' },
      amountMinor: { before: null, after: 2_400_000 },
      generateFromDate: { before: null, after: TODAY },
      status: { before: null, after: 'active' },
    })
  })
})

describe('rules service: update (AC5.6, Architecture §6)', () => {
  test('an amount-only edit leaves generate_from_date alone', async () => {
    const ruleId = await insertRule(scopeA, expenseA) // generate_from 2026-05-10
    const dto = await updateRule(
      scopeA,
      { id: ruleId, amountMinor: 3_000_000 },
      NOW,
    )
    expect(dto.amountMinor).toBe(3_000_000)
    expect((await ruleRow(ruleId)).generateFromDate).toBe('2026-05-10')

    const revisions = await db
      .select()
      .from(entityRevisions)
      .where(eq(entityRevisions.entityId, ruleId))
    expect(revisions).toHaveLength(1)
    expect(revisions[0]?.diff).toEqual({
      amountMinor: { before: 2_400_000, after: 3_000_000 },
    })
  })

  test('a schedule edit bumps generate_from_date to today and never backfills', async () => {
    const ruleId = await insertRule(scopeA, expenseA) // monthly, genFrom 05-10
    await updateRule(scopeA, { id: ruleId, frequency: 'weekly' }, NOW)
    expect((await ruleRow(ruleId)).generateFromDate).toBe(TODAY)

    const [revision] = await db
      .select()
      .from(entityRevisions)
      .where(eq(entityRevisions.entityId, ruleId))
    expect(revision?.diff).toMatchObject({
      frequency: { before: 'monthly', after: 'weekly' },
      generateFromDate: { before: '2026-05-10', after: TODAY },
    })

    // Nothing from the pre-edit window backfills (first weekly due is 07-19).
    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(0)
    expect(await ruleLedger(ruleId)).toHaveLength(0)
  })

  test('a startDate-only edit past the stored end date is a VALIDATION on startDate', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      startDate: '2026-01-10',
      generateFromDate: '2026-01-10',
      endDate: '2026-06-30',
    })
    // End-date pickers only guard the end field; moving the anchor alone
    // used to reach the database CHECK as a raw 500.
    const error = await appErrorOf(
      updateRule(scopeA, { id: ruleId, startDate: '2026-07-01' }, NOW),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.startDate).toBeDefined()

    // Nothing was written: the row stands and no update revision leaked
    // (insertRule writes no revision, so the count stays at zero).
    const row = await ruleRow(ruleId)
    expect(row).toMatchObject({
      startDate: '2026-01-10',
      endDate: '2026-06-30',
    })
    expect(await ruleRevisionCount(ruleId)).toBe(0)
  })

  test('startDate and endDate bumped together keeps working', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      startDate: '2026-01-10',
      generateFromDate: '2026-01-10',
      endDate: '2026-06-30',
    })
    const dto = await updateRule(
      scopeA,
      { id: ruleId, startDate: '2026-07-01', endDate: '2026-12-31' },
      NOW,
    )
    expect(dto).toMatchObject({
      startDate: '2026-07-01',
      endDate: '2026-12-31',
    })
    const row = await ruleRow(ruleId)
    // The schedule edit still moves generation forward (never backfills).
    expect(row).toMatchObject({
      startDate: '2026-07-01',
      endDate: '2026-12-31',
      generateFromDate: TODAY,
    })
  })

  test('an endDate-only edit against a NEW startDate stays guarded by the schema', async () => {
    // Both arriving is validated by the Zod superRefine (endDate ≥ startDate);
    // the service re-check remains for the endDate-only-vs-stored-start path.
    const ruleId = await insertRule(scopeA, expenseA, {
      startDate: '2026-03-01',
      generateFromDate: '2026-03-01',
    })
    const error = await appErrorOf(
      updateRule(
        scopeA,
        { id: ruleId, startDate: '2026-07-01', endDate: '2026-06-30' },
        NOW,
      ),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.endDate).toBeDefined()
    expect(await ruleRevisionCount(ruleId)).toBe(0) // no update revision
  })

  test('a cancelled rule is terminal: 409 on any edit', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      status: 'cancelled',
      cancelledOn: '2026-06-01',
    })
    const error = await appErrorOf(
      updateRule(scopeA, { id: ruleId, title: 'New name' }, NOW),
    )
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
  })

  test('a foreign category on update is a 404; an archived one is rejected', async () => {
    const ruleId = await insertRule(scopeA, expenseA)
    const foreign = await appErrorOf(
      updateRule(scopeA, { id: ruleId, categoryId: expenseB }, NOW),
    )
    expect(foreign).toMatchObject({ code: 'NOT_FOUND', status: 404 })

    const archived = await createCategory(
      scopeA,
      { name: 'Archived', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
    await archiveCategory(scopeA, { id: archived.id }, NOW)
    const error = await appErrorOf(
      updateRule(scopeA, { id: ruleId, categoryId: archived.id }, NOW),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
  })

  test('a no-change update writes no revision', async () => {
    const ruleId = await insertRule(scopeA, expenseA)
    await updateRule(scopeA, { id: ruleId, title: 'Rent' }, NOW)
    expect(await ruleRevisionCount(ruleId)).toBe(0)
  })
})

describe('rules service: pause and resume (AC5.5)', () => {
  test('pause stops generation and stamps the day', async () => {
    const dto = await createRuleFixture(scopeA)
    const paused = await pauseRule(scopeA, { id: dto.id }, NOW)
    expect(paused).toMatchObject({ status: 'paused', pausedOn: TODAY })

    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(0)

    const revision = await revisionByAction(dto.id, 'update')
    expect(revision.diff).toMatchObject({
      status: { before: 'active', after: 'paused' },
      pausedOn: { before: null, after: TODAY },
    })
  })

  test('resume regenerates from today and never backfills the pause', async () => {
    // Paused fixture: monthly on the 10th, paused since June.
    const ruleId = await insertRule(scopeA, expenseA, {
      status: 'paused',
      pausedOn: '2026-06-01',
    })
    const resumed = await resumeRule(scopeA, { id: ruleId }, NOW)
    expect(resumed).toMatchObject({ status: 'active', pausedOn: null })
    const row = await ruleRow(ruleId)
    expect(row.generateFromDate).toBe(TODAY)

    // Same-day materialise: NOTHING from the pause window (05-10..07-14).
    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(0)
    expect(await ruleLedger(ruleId)).toHaveLength(0)
  })

  test('resume on a rule due today posts only the today occurrence', async () => {
    const dto = await createRuleFixture(scopeA) // monthly on the 15th
    await pauseRule(scopeA, { id: dto.id }, NOW)
    await resumeRule(scopeA, { id: dto.id }, NOW)
    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(1)
    expect((await ruleTransactions(dto.id)).map((r) => r.date)).toEqual([TODAY])
  })

  test('resume on an already-active rule is a no-op (no revision)', async () => {
    const dto = await createRuleFixture(scopeA)
    await resumeRule(scopeA, { id: dto.id }, NOW)
    expect(await ruleRevisionCount(dto.id)).toBe(1) // the create only
  })

  test('pause on a cancelled rule is a 409', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      status: 'cancelled',
      cancelledOn: '2026-06-01',
    })
    const error = await appErrorOf(pauseRule(scopeA, { id: ruleId }, NOW))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
  })
})

describe('rules service: cancel (AC5.5)', () => {
  test('cancel stops generation and is terminal', async () => {
    const dto = await createRuleFixture(scopeA)
    const cancelled = await cancelRule(scopeA, { id: dto.id }, NOW)
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelledOn: TODAY })
    expect((await ruleRow(dto.id)).pausedOn).toBeNull()

    const result = await materializeForUser(scopeA, NOW)
    expect(result.transactionsCreated).toBe(0)

    await expect(
      appErrorOf(updateRule(scopeA, { id: dto.id, title: 'X' }, NOW)),
    ).resolves.toMatchObject({ code: 'CONFLICT', status: 409 })
    await expect(
      appErrorOf(resumeRule(scopeA, { id: dto.id }, NOW)),
    ).resolves.toMatchObject({ code: 'CONFLICT', status: 409 })
    await expect(
      appErrorOf(deleteRule(scopeA, { id: dto.id }, NOW)),
    ).resolves.toMatchObject({ code: 'CONFLICT', status: 409 })
  })

  test('cancel is idempotent (no extra revision)', async () => {
    const dto = await createRuleFixture(scopeA)
    await cancelRule(scopeA, { id: dto.id }, NOW)
    await cancelRule(scopeA, { id: dto.id }, NOW)
    expect(await ruleRevisionCount(dto.id)).toBe(2) // create + one cancel
  })
})

describe('rules service: delete (AC5.10)', () => {
  test('refused with counts when the rule has ledger occurrences', async () => {
    const dto = await createRuleFixture(scopeA)
    await materializeForUser(scopeA, NOW) // posts today's occurrence
    const error = await appErrorOf(deleteRule(scopeA, { id: dto.id }, NOW))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(error.message).toContain('1 transaction(s)')
    expect((await ruleRow(dto.id)).deletedAt).toBeNull()
  })

  test('allowed when zero occurrences; soft delete writes a delete revision', async () => {
    const dto = await createRuleFixture(scopeA, { startDate: '2026-09-01' })
    expect(await deleteRule(scopeA, { id: dto.id }, NOW)).toEqual({
      id: dto.id,
    })
    expect((await ruleRow(dto.id)).deletedAt).not.toBeNull()
    await expect(
      appErrorOf(getRule(scopeA, { id: dto.id }, TODAY)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    expect(await listRules(scopeA, {}, TODAY)).toEqual({ items: [], total: 0 })

    const revision = await revisionByAction(dto.id, 'delete')
    expect(revision).toMatchObject({
      entityType: 'recurring_rule',
      action: 'delete',
    })
    expect(revision.diff.deletedAt).toEqual({
      before: null,
      after: NOW.toISOString(),
    })
  })

  test('deleting an already-trashed rule is a CONFLICT', async () => {
    const dto = await createRuleFixture(scopeA, { startDate: '2026-09-01' })
    await deleteRule(scopeA, { id: dto.id }, NOW)
    const error = await appErrorOf(deleteRule(scopeA, { id: dto.id }, NOW))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
  })
})

describe('rules service: list and getRule (AC5.8)', () => {
  test('next due date and yearly cost: clamped monthly vs weekly', async () => {
    // Monthly on the 31st: Feb clamps to the 28th; 12 occurrences in the
    // window [2026-07-15, 2027-07-14) → 12 × ₹10.00.
    const clamped = await createRuleFixture(scopeA, {
      title: 'Clamped',
      amountMinor: 1_000,
      startDate: '2026-01-31',
    })
    expect(clamped.nextDueDate).toBe('2026-07-31')
    expect(clamped.yearlyCostMinor).toBe(12_000)

    // Weekly from today: [2026-07-15, 2027-07-15) holds exactly 53 weeks.
    const weekly = await createRuleFixture(scopeA, {
      title: 'Weekly',
      amountMinor: 10_000,
      frequency: 'weekly',
      startDate: TODAY,
    })
    expect(weekly.nextDueDate).toBe(TODAY)
    expect(weekly.yearlyCostMinor).toBe(530_000)
  })

  test('paused and cancelled rules have no next due date', async () => {
    await createRuleFixture(scopeA, { title: 'Live' })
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
    const page = await listRules(scopeA, {}, TODAY)
    expect(page.total).toBe(3)
    const byTitle = new Map(page.items.map((item) => [item.title, item]))
    expect(byTitle.get('Live')?.nextDueDate).toBe(TODAY)
    expect(byTitle.get('PausedRule')?.nextDueDate).toBeNull()
    expect(byTitle.get('CancelledRule')?.nextDueDate).toBeNull()
  })

  test('a rule past its inclusive end date has no next due date', async () => {
    const dto = await createRuleFixture(scopeA, { endDate: '2026-07-10' })
    expect(dto.nextDueDate).toBeNull() // next (07-15) is past the end
  })

  test('status filters and getRule; trashed rules disappear', async () => {
    const active = await createRuleFixture(scopeA, { title: 'Live' })
    await insertRule(scopeA, expenseA, {
      title: 'PausedRule',
      status: 'paused',
      pausedOn: '2026-06-01',
    })

    expect(await listRules(scopeA, { status: 'active' }, TODAY)).toMatchObject({
      total: 1,
    })
    expect(await listRules(scopeA, { status: 'paused' }, TODAY)).toMatchObject({
      total: 1,
    })

    const dto = await getRule(scopeA, { id: active.id }, TODAY)
    expect(dto.title).toBe('Live')
    await deleteRule(scopeA, { id: active.id }, NOW)
    await expect(
      appErrorOf(getRule(scopeA, { id: active.id }, TODAY)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })
})

describe('rules service: draft from transaction (AC5.9)', () => {
  test('prefills kind, amount, currency, category and title from notes', async () => {
    const txn = await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '1,250.50',
        date: TODAY,
        categoryId: expenseA,
        notes: 'Internet bill',
      },
      NOW,
    )
    expect(
      await getRuleDraftFromTransaction(scopeA, { transactionId: txn.id }),
    ).toEqual({
      transactionId: txn.id,
      cardId: null,
      kind: 'expense',
      amountMinor: 125_050,
      currency: 'INR',
      categoryId: expenseA,
      title: 'Internet bill',
      date: TODAY,
      isRecurring: false,
    })
  })

  test('a foreign transaction is a 404; a trashed one is a 404', async () => {
    const foreign = await createTransaction(
      scopeB,
      {
        kind: 'expense',
        amount: '100',
        date: TODAY,
        categoryId: expenseB,
      },
      NOW,
    )
    await expect(
      appErrorOf(
        getRuleDraftFromTransaction(scopeA, { transactionId: foreign.id }),
      ),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })

    const own = await createTransaction(
      scopeA,
      { kind: 'expense', amount: '100', date: TODAY, categoryId: expenseA },
      NOW,
    )
    await softDeleteTransaction(scopeA, { id: own.id }, NOW)
    await expect(
      appErrorOf(
        getRuleDraftFromTransaction(scopeA, { transactionId: own.id }),
      ),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  test('a generated transaction drafts with isRecurring=true', async () => {
    const ruleId = await insertRule(scopeA, expenseA)
    await materializeForUser(scopeA, NOW)
    const [first] = await ruleTransactions(ruleId)
    if (!first) throw new Error('materialiser created no transaction')
    const draft = await getRuleDraftFromTransaction(scopeA, {
      transactionId: first.id,
    })
    expect(draft.isRecurring).toBe(true)
    expect(draft.title).toBe('from rule “Rent”')
  })

  test('a long note truncates the title prefill to the 120-char cap', async () => {
    const txn = await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '100',
        date: TODAY,
        categoryId: expenseA,
        notes: 'x'.repeat(150),
      },
      NOW,
    )
    const draft = await getRuleDraftFromTransaction(scopeA, {
      transactionId: txn.id,
    })
    expect(draft.title).toHaveLength(120)
  })
})

describe('rules service two-user isolation (ADR-0004)', () => {
  test("user B gets 404/empty on every user A rule id and A's category", async () => {
    const rule = await createRuleFixture(scopeA)

    await expect(
      appErrorOf(updateRule(scopeB, { id: rule.id, title: 'X' }, NOW)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    await expect(
      appErrorOf(pauseRule(scopeB, { id: rule.id }, NOW)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    await expect(
      appErrorOf(resumeRule(scopeB, { id: rule.id }, NOW)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    await expect(
      appErrorOf(cancelRule(scopeB, { id: rule.id }, NOW)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    await expect(
      appErrorOf(deleteRule(scopeB, { id: rule.id }, NOW)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
    await expect(
      appErrorOf(getRule(scopeB, { id: rule.id }, TODAY)),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })

    expect(await listRules(scopeB, {}, TODAY)).toEqual({ items: [], total: 0 })

    const txnA = await createTransaction(
      scopeA,
      { kind: 'expense', amount: '100', date: TODAY, categoryId: expenseA },
      NOW,
    )
    await expect(
      appErrorOf(
        getRuleDraftFromTransaction(scopeB, { transactionId: txnA.id }),
      ),
    ).resolves.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })
})

/* ------------------------------------------------------------------ *
 * Task 4.5 — the upcoming projection (AC6.1–AC6.5).
 * ------------------------------------------------------------------ */

describe('upcoming projection (AC6.1–AC6.5)', () => {
  test('lists only active rules, respects end dates, stays inside 30 days', async () => {
    // Weekly: 5 occurrences in [07-15, 08-13].
    await insertRule(scopeA, expenseA, {
      title: 'Gym',
      amountMinor: 50_000,
      frequency: 'weekly',
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
    })
    // Weekly but ended 07-20 (inclusive): only 07-15 remains.
    await insertRule(scopeA, expenseA, {
      title: 'Ended',
      amountMinor: 50_000,
      frequency: 'weekly',
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
      endDate: '2026-07-20',
    })
    // Monthly on the 10th: 07-10 is past, 08-10 is inside the window.
    await insertRule(scopeA, expenseA, {
      title: 'Rent',
      startDate: '2026-07-10',
      generateFromDate: '2026-07-10',
    })
    // Inactive rules never project.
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
    const trashed = await insertRule(scopeA, expenseA, {
      title: 'TrashedRule',
    })
    await db
      .update(recurringRules)
      .set({ deletedAt: NOW })
      .where(eq(recurringRules.id, trashed))

    const view = await upcomingBills(scopeA, { today: TODAY })

    // Sorted by dueDate, then title: 'Ended' before 'Gym' on 07-15.
    expect(view.items.map((item) => `${item.dueDate} ${item.title}`)).toEqual([
      '2026-07-15 Ended',
      '2026-07-15 Gym',
      '2026-07-22 Gym',
      '2026-07-29 Gym',
      '2026-08-05 Gym',
      '2026-08-10 Rent',
      '2026-08-12 Gym',
    ])
    expect(view.items.every((item) => item.dueDate <= WINDOW_END)).toBe(true)
    expect(view.items.filter((item) => item.postsToday)).toHaveLength(2)
    expect(view.items[0]).toMatchObject({
      ruleId: expect.any(String),
      kind: 'expense',
      amountMinor: 50_000,
      currency: 'INR',
      categoryName: 'Rent',
      categoryColor: '#3b82f6',
      daysUntil: 0,
      postsToday: true,
    })
    // AC6.3: the 30-day period total (6×₹500 + ₹24,000 = ₹27,000).
    expect(view.next30DaysTotals).toEqual([
      { currency: 'INR', amountMinor: 2_700_000 },
    ])
  })

  test('month-end clamping: the 31st rule shows 28 Feb and 31 Mar in the grid', async () => {
    await insertRule(scopeA, expenseA, {
      title: 'Rent',
      startDate: '2026-01-31',
      generateFromDate: '2026-01-31',
    })
    const february = await upcomingBills(scopeA, {
      today: TODAY,
      month: '2026-02',
    })
    expect(february.monthGrid.month).toBe('2026-02')
    expect(february.monthGrid.days).toEqual([
      {
        date: '2026-02-28',
        occurrences: [
          {
            ruleId: expect.any(String),
            title: 'Rent',
            kind: 'expense',
            isInvestment: false,
            amountMinor: 2_400_000,
            currency: 'INR',
          },
        ],
        totals: [{ currency: 'INR', amountMinor: 2_400_000 }],
      },
    ])

    const march = await upcomingBills(scopeA, {
      today: TODAY,
      month: '2026-03',
    })
    expect(march.monthGrid.days.map((day) => day.date)).toEqual(['2026-03-31'])
  })

  test('totals are grouped per currency and never summed across', async () => {
    await insertRule(scopeA, expenseA, {
      title: 'Gym',
      amountMinor: 50_000,
      frequency: 'weekly',
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
    })
    await insertRule(scopeA, expenseA, {
      title: 'USD bill',
      currency: 'USD',
      amountMinor: 10_000,
      frequency: 'monthly',
      startDate: '2026-07-20',
      generateFromDate: '2026-07-20',
    })
    const view = await upcomingBills(scopeA, { today: TODAY })
    expect(view.next30DaysTotals).toEqual([
      { currency: 'INR', amountMinor: 250_000 },
      { currency: 'USD', amountMinor: 10_000 },
    ])
    expect(
      view.monthGrid.totals.every((total) => total.currency !== 'INRUSD'),
    ).toBe(true)
  })

  test('defaults the month to today’s month, including already-past days', async () => {
    await insertRule(scopeA, expenseA, {
      title: 'Rent',
      startDate: '2026-07-10',
      generateFromDate: '2026-07-10',
    })
    const view = await upcomingBills(scopeA, { today: TODAY })
    expect(view.month).toBe('2026-07')
    expect(view.monthGrid.month).toBe('2026-07')
    expect(view.monthGrid.days.map((day) => day.date)).toEqual(['2026-07-10'])
  })

  test('user B sees none of user A’s bills (ADR-0004)', async () => {
    await insertRule(scopeA, expenseA)
    const view = await upcomingBills(scopeB, { today: TODAY })
    expect(view.items).toEqual([])
    expect(view.next30DaysTotals).toEqual([])
    expect(view.monthGrid.days).toEqual([])
  })
})

/* ------------------------------------------------------------------ *
 * Task 4.7 — the remaining "Tests required" cases: five concurrent
 * runs, the six-week gap, pause/resume timing, the amount change after
 * generation, and the cron/dev-runner aggregate over two users.
 * LATER_TODAY is the same IST day as NOW; SIX_WEEKS_LATER is NOW+42d.
 * ------------------------------------------------------------------ */

const LATER_TODAY = new Date('2026-07-15T14:45:00.000Z')
const SIX_WEEKS_LATER = new Date('2026-08-26T10:30:00.000Z')
const AUG_10 = new Date('2026-08-10T10:30:00.000Z')

describe('five concurrent runs (plan 4.7, risk #2)', () => {
  test('racing materialisations post each due date exactly once', async () => {
    const ruleId = await insertRule(scopeA, expenseA) // monthly on the 10th: 3 dues
    const runs = await Promise.all(
      Array.from({ length: 5 }, () => materializeForUser(scopeA, NOW)),
    )

    // No run may fail; runs that arrive after the winner report nothing.
    for (const run of runs) {
      expect(run.failedRules).toBe(0)
      expect([0, 1]).toContain(run.rulesProcessed)
    }
    // The reported counts may split arbitrarily across the racers, but
    // together they can never exceed one posting per due date.
    const created = runs.reduce((sum, run) => sum + run.transactionsCreated, 0)
    expect(created).toBe(3)

    // The DATABASE state is the contract: exactly one ledger row and one
    // transaction per due date, each ledger row linked to a distinct txn.
    const ledger = await ruleLedger(ruleId)
    expect(ledger.map((row) => row.dueDate)).toEqual([
      '2026-05-10',
      '2026-06-10',
      '2026-07-10',
    ])
    const transactionIds = ledger.map((row) => row.transactionId)
    expect(transactionIds.every((id) => id !== null)).toBe(true)
    expect(new Set(transactionIds).size).toBe(3)
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      '2026-05-10',
      '2026-06-10',
      '2026-07-10',
    ])

    // Once settled, the day stamp short-circuits the next same-day run.
    const second = await materializeForUser(scopeA, NOW)
    expect(second).toEqual({
      rulesProcessed: 0,
      transactionsCreated: 0,
      failedRules: 0,
      skipped: true,
    })
    expect(await ruleLedger(ruleId)).toHaveLength(3)
    expect(await ruleTransactions(ruleId)).toHaveLength(3)
  })
})

describe('six-week gap (plan 4.7: every missed occurrence, original due date)', () => {
  test('weekly: six missed postings land with their original dates', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      title: 'Gym',
      amountMinor: 50_000,
      frequency: 'weekly',
      startDate: '2026-07-01',
      generateFromDate: '2026-07-01',
    })
    expect((await materializeForUser(scopeA, NOW)).transactionsCreated).toBe(3)

    const afterGap = await materializeForUser(scopeA, SIX_WEEKS_LATER)
    expect(afterGap).toMatchObject({ transactionsCreated: 6, skipped: false })
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      '2026-07-01',
      '2026-07-08',
      '2026-07-15',
      '2026-07-22',
      '2026-07-29',
      '2026-08-05',
      '2026-08-12',
      '2026-08-19',
      '2026-08-26',
    ])
    const ledger = await ruleLedger(ruleId)
    expect(ledger).toHaveLength(9)
    expect(new Set(ledger.map((row) => row.dueDate)).size).toBe(9)
  })

  test('monthly: the missed 08-10 posts once, with its original date', async () => {
    const ruleId = await insertRule(scopeA, expenseA) // monthly, anchored on the 10th
    expect((await materializeForUser(scopeA, NOW)).transactionsCreated).toBe(3)

    const afterGap = await materializeForUser(scopeA, SIX_WEEKS_LATER)
    expect(afterGap).toMatchObject({ transactionsCreated: 1, skipped: false })
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      '2026-05-10',
      '2026-06-10',
      '2026-07-10',
      '2026-08-10',
    ])
    expect(await ruleLedger(ruleId)).toHaveLength(4)
  })
})

describe('pause and resume timing (AC5.5)', () => {
  test('paused on its due day: nothing posts while paused; resume posts today', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      startDate: TODAY, // the first occurrence falls due today
      generateFromDate: TODAY,
    })
    await pauseRule(scopeA, { id: ruleId }, NOW)
    const whilePaused = await materializeForUser(scopeA, NOW)
    expect(whilePaused.transactionsCreated).toBe(0)
    expect(await ruleLedger(ruleId)).toHaveLength(0)

    // Resume later the SAME day: generate_from = today, never a backfill.
    const resumed = await resumeRule(scopeA, { id: ruleId }, LATER_TODAY)
    expect(resumed.status).toBe('active')
    const afterResume = await materializeForUser(scopeA, LATER_TODAY)
    expect(afterResume).toMatchObject({ transactionsCreated: 1 })
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      TODAY,
    ])

    // The fresh run stamped the day: a same-day re-run posts nothing.
    const again = await materializeForUser(scopeA, LATER_TODAY)
    expect(again.skipped).toBe(true)
    expect(await ruleLedger(ruleId)).toHaveLength(1)
  })

  test('resumed mid-month: the missed due date never posts; the next due does', async () => {
    // Monthly on the 10th, paused since June: 06-10 and 07-10 were missed.
    const ruleId = await insertRule(scopeA, expenseA, {
      status: 'paused',
      pausedOn: '2026-06-01',
    })
    await resumeRule(scopeA, { id: ruleId }, NOW) // generate_from = today
    const run = await materializeForUser(scopeA, NOW)
    expect(run.transactionsCreated).toBe(0)
    expect(await ruleLedger(ruleId)).toHaveLength(0)

    // The first occurrence ≥ today (08-10) posts on its own due day.
    const nextDue = await materializeForUser(scopeA, AUG_10)
    expect(nextDue).toMatchObject({ transactionsCreated: 1 })
    expect((await ruleTransactions(ruleId)).map((row) => row.date)).toEqual([
      '2026-08-10',
    ])
    expect(await ruleLedger(ruleId)).toHaveLength(1)
  })
})

describe('amount change after generation (AC5.6)', () => {
  test('the next occurrence posts the new amount; the old one keeps the old', async () => {
    const ruleId = await insertRule(scopeA, expenseA, {
      title: 'Gym',
      amountMinor: 100_000, // ₹1,000.00
      frequency: 'weekly',
      startDate: '2026-07-09',
      generateFromDate: '2026-07-09',
    })
    await materializeForUser(scopeA, NOW) // posts 07-09 at the original amount
    await updateRule(scopeA, { id: ruleId, amountMinor: 250_000 }, NOW) // ₹2,500.00

    const next = await materializeForUser(scopeA, TOMORROW)
    expect(next).toMatchObject({ transactionsCreated: 1 })

    const txns = await db
      .select({
        date: transactionsTable.date,
        amountMinor: transactionsTable.amountMinor,
      })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    const amountOn = new Map(txns.map((row) => [row.date, row.amountMinor]))
    expect(amountOn.get('2026-07-09')).toBe(100_000) // history untouched
    expect(amountOn.get('2026-07-16')).toBe(250_000) // new posting, new amount

    // The ledger snapshots the amount per occurrence as well.
    const ledger = await db
      .select({
        dueDate: recurringOccurrences.dueDate,
        amountMinor: recurringOccurrences.amountMinor,
      })
      .from(recurringOccurrences)
      .where(eq(recurringOccurrences.ruleId, ruleId))
    const ledgerAmountOn = new Map(
      ledger.map((row) => [row.dueDate, row.amountMinor]),
    )
    expect(ledgerAmountOn.get('2026-07-09')).toBe(100_000)
    expect(ledgerAmountOn.get('2026-07-16')).toBe(250_000)
  })
})

describe('materializeForAllUsers (cron + dev runner, ADR-0008)', () => {
  test('two users each get their own postings; the summary counts are exact', async () => {
    const ruleA = await insertRule(scopeA, expenseA) // monthly on the 10th: 3 dues
    const ruleB = await insertRule(scopeB, expenseB, {
      title: 'Gym',
      amountMinor: 50_000,
      frequency: 'weekly',
      startDate: '2026-07-08',
      generateFromDate: '2026-07-08', // 07-08 and 07-15 are due by NOW
    })

    const summary = await materializeForAllUsers(NOW)
    expect(summary).toEqual({
      usersProcessed: 2,
      usersFailed: 0,
      transactionsCreated: 5, // 3 for A + 2 for B
      failedRules: 0,
    })

    // Every posting stays inside its own user scope: A's transactions
    // reference A's rule and A's category only — and vice versa.
    const txns = await db
      .select({
        userId: transactionsTable.userId,
        ruleId: transactionsTable.recurringRuleId,
        categoryId: transactionsTable.categoryId,
      })
      .from(transactionsTable)
    expect(txns).toHaveLength(5)
    for (const txn of txns) {
      if (txn.userId === userA) {
        expect(txn.ruleId).toBe(ruleA)
        expect(txn.categoryId).toBe(expenseA)
      } else {
        expect(txn.userId).toBe(userB)
        expect(txn.ruleId).toBe(ruleB)
        expect(txn.categoryId).toBe(expenseB)
      }
    }
    // The ledger is scoped the same way: no rule appears under the wrong user.
    const ledger = await db
      .select({
        userId: recurringOccurrences.userId,
        ruleId: recurringOccurrences.ruleId,
      })
      .from(recurringOccurrences)
    expect(ledger).toHaveLength(5)
    for (const row of ledger) {
      expect(row.ruleId).toBe(row.userId === userA ? ruleA : ruleB)
    }
    // One aggregate run stamped BOTH users.
    const stamps = await db
      .select({ id: users.id, stamp: users.lastRecurringRunOn })
      .from(users)
    expect(new Map(stamps.map((row) => [row.id, row.stamp]))).toEqual(
      new Map([
        [userA, TODAY],
        [userB, TODAY],
      ]),
    )

    // A second aggregate run posts nothing (per-user day stamps).
    const again = await materializeForAllUsers(NOW)
    expect(again).toEqual({
      usersProcessed: 2,
      usersFailed: 0,
      transactionsCreated: 0,
      failedRules: 0,
    })
  })
})

test('SIP rule posts once, keeps its snapshot, and separates calendar projections from spending', async () => {
  await db
    .update(users)
    .set({ investmentReporting: true })
    .where(eq(users.id, userA))
  await updateCategory(scopeA, { id: expenseA, isInvestment: true }, NOW)
  const ruleId = await insertRule(scopeA, expenseA, {
    title: 'Monthly SIP',
    startDate: TODAY,
    generateFromDate: TODAY,
  })
  await insertRule(scopeB, expenseB)
  const rules = await listRules(scopeA, { investmentsOnly: true }, TODAY)
  expect(rules.total).toBe(1)
  expect(rules.items[0]).toMatchObject({ id: ruleId, isInvestment: true })
  const month = { month: '2026-07', today: TODAY }
  const days = [
    {
      date: TODAY,
      income: [],
      expense: [],
      investment: [{ currency: 'INR', amountMinor: 2_400_000 }],
    },
  ]
  expect((await calendarMonth(scopeA, month)).days).toEqual(days)
  await materializeForUser(scopeA, NOW)
  await materializeForUser(scopeA, NOW)
  expect((await calendarMonth(scopeA, month)).days).toEqual(days)
  await updateCategory(scopeA, { id: expenseA, isInvestment: false }, TOMORROW)
  expect(
    (await listRules(scopeA, { investmentsOnly: true }, TODAY)).total,
  ).toBe(0)
  const posted = await listTransactions(scopeA, {
    reportingClassification: 'investment',
    recurring: true,
  })
  expect(posted.items).toHaveLength(1)
  expect(posted.items[0]?.amountMinor).toBe(2_400_000)
  expect((await calendarMonth(scopeA, month)).days).toEqual(days)
})
