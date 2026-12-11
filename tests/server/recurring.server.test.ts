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
import { createCategory } from '../../src/features/categories/server/service'
import { softDeleteTransaction } from '../../src/features/transactions/server/service'
import * as txnRepo from '../../src/features/transactions/server/repo'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')
const TOMORROW = new Date('2026-07-16T10:30:00.000Z')
const TODAY = '2026-07-15'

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
