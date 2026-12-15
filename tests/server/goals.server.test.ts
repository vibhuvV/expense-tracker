/**
 * Goals service against a real PostgreSQL (task 6.3, AC11.1–AC11.3):
 * CRUD + archive + achieve lifecycle, add/withdraw entries with signed
 * amounts, progress and required-monthly-saving, entries NEVER creating
 * transactions, revisions, the composite FK at the database level, and
 * two-user isolation (ADR-0004). `now`/`today` are injected — no clock
 * mocking (ADR-0006).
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
  entityRevisions,
  goalEntries,
  savingsGoals,
  transactions,
  users,
} from '../../src/db/schema'
import {
  achieveGoal,
  addGoalEntry,
  archiveGoal,
  createGoal,
  listGoals,
  updateGoal,
  withdrawGoalEntry,
} from '../../src/features/goals/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-12-15T10:30:00.000Z') // IST day 2026-12-15
/** A tick after NOW: multi-write revision sequences order by (createdAt, id). */
const NOW_NEXT = new Date(NOW.getTime() + 1)
const TODAY = '2026-12-15'

async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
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

async function revisionsOf(
  scope: Scope,
  entityType: string,
): Promise<Array<{ action: string; entityId: string }>> {
  return db
    .select({ action: entityRevisions.action, entityId: entityRevisions.entityId })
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
}

async function transactionCount(userId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(transactions)
    .where(eq(transactions.userId, userId))
  return row?.count ?? 0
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
  userA = await insertUser('goals-a@example.test', 'User A')
  userB = await insertUser('goals-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
})

/** A funded goal: target ₹12,000 by June 2027, ₹2,000 saved (AC11.1 shape). */
async function fundedGoal(scope: Scope): Promise<string> {
  const goal = await createGoal(
    scope,
    { name: 'Emergency fund', target: '12000', targetDate: '2027-06-20' },
    NOW,
  )
  await addGoalEntry(
    scope,
    { goalId: goal.id, amount: '2000', date: '2026-12-15', note: 'first deposit' },
    NOW,
  )
  return goal.id
}

describe('createGoal', () => {
  test('creates an active goal with zero progress (AC11.1)', async () => {
    const goal = await createGoal(
      scopeA,
      { name: 'New laptop', target: '1,20,000.50' },
      NOW,
    )
    expect(goal).toMatchObject({
      name: 'New laptop',
      status: 'active',
      targetMinor: 12_000_050,
      currency: 'INR',
      targetDate: null,
      savedMinor: 0,
      remainingMinor: 12_000_050,
      progressPercent: 0,
      entryCount: 0,
    })
    // No target date → required is null, never a fake number.
    expect(goal.requiredMonthlySavingMinor).toBeNull()
    expect((await revisionsOf(scopeA, 'savings_goal')).map((r) => r.action)).toEqual([
      'create',
    ])
  })

  test('computes required monthly saving against the injected today', async () => {
    const goal = await createGoal(
      scopeA,
      { name: 'Trip', target: '12000', targetDate: '2027-06-20' },
      NOW,
    )
    // 2026-12 → 2027-06 = 6 months; 1_200_000 / 6 exact.
    expect(goal.requiredMonthlySavingMinor).toBe(200_000)
    const listed = await listGoals(scopeA, TODAY)
    expect(listed[0]?.requiredMonthlySavingMinor).toBe(200_000)
  })

  test('validation: empty name, zero amount, bad dates', async () => {
    const emptyName = await appErrorOf(
      createGoal(scopeA, { name: '   ', target: '100' }, NOW),
    )
    expect(emptyName.code).toBe('VALIDATION')
    const zero = await appErrorOf(
      createGoal(scopeA, { name: 'X', target: '0' }, NOW),
    )
    expect(zero.code).toBe('VALIDATION')
    const badDate = await appErrorOf(
      createGoal(scopeA, { name: 'X', target: '100', targetDate: '2026-02-30' }, NOW),
    )
    expect(badDate.code).toBe('VALIDATION')
    const manyDecimals = await appErrorOf(
      createGoal(scopeA, { name: 'X', target: '10.999' }, NOW),
    )
    expect(manyDecimals.code).toBe('VALIDATION')
  })
})

describe('entries: progress, sign and AC11.3', () => {
  test('add and withdraw move progress; rows are signed; the DTO refreshes', async () => {
    const goalId = await fundedGoal(scopeA)
    const goal = await listGoals(scopeA, TODAY).then(
      (rows) => rows.find((row) => row.id === goalId),
    )
    expect(goal).toMatchObject({
      savedMinor: 200_000,
      remainingMinor: 1_000_000,
      progressPercent: 200_000 / 1_200_000,
      entryCount: 1,
      // 1_000_000 remaining over 6 months → 166_667 (ceil).
      requiredMonthlySavingMinor: 166_667,
    })
    const after = await withdrawGoalEntry(
      scopeA,
      { goalId, amount: '500', date: '2026-12-16', note: 'sneaky coffee fund raid' },
      NOW,
    )
    expect(after).toMatchObject({
      savedMinor: 150_000,
      remainingMinor: 1_050_000,
      entryCount: 2,
    })
    const [entry] = await db
      .select({ amountMinor: goalEntries.amountMinor })
      .from(goalEntries)
      .where(
        and(eq(goalEntries.userId, userA), eq(goalEntries.goalId, goalId)),
      )
      .orderBy(goalEntries.date)
    expect(entry?.amountMinor).toBe(200_000) // stored positive
    const withdrawals = await db
      .select({ amountMinor: goalEntries.amountMinor })
      .from(goalEntries)
      .where(and(eq(goalEntries.userId, userA), eq(goalEntries.goalId, goalId)))
    expect(withdrawals.map((row) => row.amountMinor).sort((a, b) => a - b)).toEqual([
      -50_000,
      200_000,
    ])
  })

  test('entries NEVER create transactions (AC11.3)', async () => {
    const goalId = await fundedGoal(scopeA)
    await withdrawGoalEntry(scopeA, { goalId, amount: '250', date: '2026-12-16' }, NOW)
    expect(await transactionCount(userA)).toBe(0)
    expect(await transactionCount(userB)).toBe(0)
  })

  test('withdrawals can overdraw the goal; progress goes negative', async () => {
    const goalId = await fundedGoal(scopeA)
    const overdrawn = await withdrawGoalEntry(
      scopeA,
      { goalId, amount: '3000', date: '2026-12-17' },
      NOW,
    )
    expect(overdrawn.savedMinor).toBe(-100_000)
    expect(overdrawn.progressPercent).toBeLessThan(0)
    // Overdrawn grows the remaining amount: 1_300_000 over 6 months → ceil.
    expect(overdrawn.requiredMonthlySavingMinor).toBe(216_667)
  })

  test('validation: zero or malformed entry amounts are rejected', async () => {
    const goalId = await fundedGoal(scopeA)
    const zero = await appErrorOf(
      addGoalEntry(scopeA, { goalId, amount: '0', date: '2026-12-16' }, NOW),
    )
    expect(zero.code).toBe('VALIDATION')
    const junk = await appErrorOf(
      addGoalEntry(scopeA, { goalId, amount: '12.345', date: '2026-12-16' }, NOW),
    )
    expect(junk.code).toBe('VALIDATION')
  })
})

describe('update / archive / achieve lifecycle', () => {
  test('update changes name/target/date and clears the date with null', async () => {
    const goalId = await fundedGoal(scopeA)
    const updated = await updateGoal(
      scopeA,
      { id: goalId, name: 'Rainy day', targetDate: null },
      NOW_NEXT,
    )
    expect(updated).toMatchObject({ name: 'Rainy day', targetDate: null })
    expect(updated.requiredMonthlySavingMinor).toBeNull() // no date → null
    const same = await updateGoal(
      scopeA,
      { id: goalId, name: 'Rainy day' },
      new Date(NOW.getTime() + 2),
    )
    expect(same.updatedAt).toBe(updated.updatedAt) // no change → no write
    const actions = (await revisionsOf(scopeA, 'savings_goal')).map((r) => r.action)
    expect(actions).toEqual(['create', 'update'])
  })

  test('achieved is terminal: no edits, no entries, no un-achieve', async () => {
    const goalId = await fundedGoal(scopeA)
    const achieved = await achieveGoal(scopeA, { id: goalId }, NOW)
    expect(achieved.status).toBe('achieved')
    const again = await achieveGoal(scopeA, { id: goalId }, NOW) // no-op
    expect(again.status).toBe('achieved')
    const edit = await appErrorOf(updateGoal(scopeA, { id: goalId, name: 'X' }, NOW))
    expect(edit.code).toBe('CONFLICT')
    const entry = await appErrorOf(
      addGoalEntry(scopeA, { goalId, amount: '100', date: '2026-12-16' }, NOW),
    )
    expect(entry.code).toBe('CONFLICT')
    const withdraw = await appErrorOf(
      withdrawGoalEntry(scopeA, { goalId, amount: '100', date: '2026-12-16' }, NOW),
    )
    expect(withdraw.code).toBe('CONFLICT')
  })

  test('archive is the only removal and works with entries (AC11.2); it is idempotent', async () => {
    const goalId = await fundedGoal(scopeA) // has entries
    const archived = await archiveGoal(scopeA, { id: goalId }, NOW_NEXT)
    expect(archived.status).toBe('archived')
    const again = await archiveGoal(scopeA, { id: goalId }, NOW) // no-op
    expect(again.status).toBe('archived')
    const edit = await appErrorOf(updateGoal(scopeA, { id: goalId, name: 'X' }, NOW))
    expect(edit.code).toBe('CONFLICT')
    const achieve = await appErrorOf(achieveGoal(scopeA, { id: goalId }, NOW))
    expect(achieve.code).toBe('CONFLICT')
    const actions = (await revisionsOf(scopeA, 'savings_goal')).map((r) => r.action)
    expect(actions).toEqual(['create', 'delete'])
    // The goal survives (soft archive) with its entries intact.
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(savingsGoals)
      .where(eq(savingsGoals.userId, userA))
    expect(row?.count).toBe(1)
  })

  test('an achieved goal can still be archived (cleanup), but nothing else', async () => {
    const goalId = await fundedGoal(scopeA)
    await achieveGoal(scopeA, { id: goalId }, NOW)
    const archived = await archiveGoal(scopeA, { id: goalId }, NOW)
    expect(archived.status).toBe('archived')
  })
})

describe('two-user isolation (ADR-0004)', () => {
  test('user B cannot see or mutate user A’s goal', async () => {
    const goalId = await fundedGoal(scopeA)
    const listed = await listGoals(scopeB, TODAY)
    expect(listed).toHaveLength(0)
    const attempts = [
      () => updateGoal(scopeB, { id: goalId, name: 'Stolen' }, NOW),
      () => archiveGoal(scopeB, { id: goalId }, NOW),
      () => achieveGoal(scopeB, { id: goalId }, NOW),
      () => addGoalEntry(scopeB, { goalId, amount: '100', date: '2026-12-16' }, NOW),
      () => withdrawGoalEntry(scopeB, { goalId, amount: '100', date: '2026-12-16' }, NOW),
    ]
    for (const attempt of attempts) {
      const error = await appErrorOf(attempt())
      expect(error.code).toBe('NOT_FOUND')
    }
    // …and the database itself refuses a cross-user entry (composite FK).
    let fkRejected = false
    try {
      await db.insert(goalEntries).values({
        id: crypto.randomUUID(),
        userId: userB,
        goalId,
        amountMinor: 100,
        date: '2026-12-16',
      })
    } catch {
      fkRejected = true
    }
    expect(fkRejected).toBe(true)
    expect(await transactionCount(userA)).toBe(0)
  })
})
