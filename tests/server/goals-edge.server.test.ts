/**
 * Goals edge cases (task 6.5) — sharper pins around the lifecycle and the
 * money/date boundaries the main suite leaves open:
 * - required-monthly-saving is recomputed on EVERY read from the injected
 *   `today` (never stored), with the calendar-edge target dates: end of the
 *   current month (0 months left → null, pinned as implemented), next month
 *   (1 → the whole remaining), a leap-Feb target and 30/31-day months
 *   (the divisor is the calendar-month difference, days ignored);
 * - entries on an ARCHIVED goal are refused (achieved is covered by the
 *   main suite; archived is not);
 * - withdrawal edges: from zero, exactly to zero, and duplicates;
 * - AC11.3 sharpened: a full add/withdraw cycle next to a PRE-EXISTING
 *   transaction leaves that transaction untouched AND writes no
 *   'transaction' revision rows — goal entries log only goal entities;
 * - ceiling amounts stay exact safe integers through the SQL SUM;
 * - notes and entry dates: an empty note stores NULL, past/leap-day entry
 *   dates are accepted, non-real dates are refused;
 * - archive-after-achieve is idempotent (one delete revision, entries kept);
 * - two-user isolation on every mutating path (ADR-0004).
 *
 * `now`/`today` are injected (ADR-0006); money is integer paise (ADR-0005).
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
  transactions,
  users,
} from '../../src/db/schema'
import { createCategory } from '../../src/features/categories/server/service'
import {
  addGoalEntry,
  archiveGoal,
  achieveGoal,
  createGoal,
  listGoals,
  updateGoal,
  withdrawGoalEntry,
} from '../../src/features/goals/server/service'
import { createTransaction } from '../../src/features/transactions/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-12-15T10:30:00.000Z') // IST day 2026-12-15
/** Later instants for lifecycle steps: revisions stamped with the SAME
 * `now` have no defined order (ties break on random ids), so tests that
 * assert revision sequences advance the clock instead. */
const T1 = new Date('2026-12-15T10:30:01.000Z')
const T2 = new Date('2026-12-15T10:30:02.000Z')
const T3 = new Date('2026-12-15T10:30:03.000Z')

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

async function goalRevisions(scope: Scope): Promise<string[]> {
  const rows = await db
    .select({ action: entityRevisions.action, entityType: entityRevisions.entityType })
    .from(entityRevisions)
    .where(eq(entityRevisions.userId, scope.userId))
    .orderBy(entityRevisions.createdAt, entityRevisions.id)
  return rows
    .filter((row) => row.entityType === 'savings_goal')
    .map((row) => row.action)
}

/** Goal for `target` with an optional target date, created today (2026-12-15). */
function makeGoal(scope: Scope, target: string, targetDate?: string) {
  return createGoal(scope, { name: 'Edge goal', target, targetDate }, NOW)
}

async function savedOf(scope: Scope, goalId: string): Promise<number> {
  const [row] = await db
    .select({ savedMinor: sql<number>`coalesce(sum(${goalEntries.amountMinor}), 0)::bigint` })
    .from(goalEntries)
    .where(and(eq(goalEntries.userId, scope.userId), eq(goalEntries.goalId, goalId)))
  return row?.savedMinor ?? 0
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
  userA = await insertUser('goals-edge-a@example.test', 'User A')
  userB = await insertUser('goals-edge-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
})

describe('required monthly saving: recomputed on read, calendar edges', () => {
  test('the same goal reports different requirements as `today` moves (never stored)', async () => {
    const goal = await makeGoal(scopeA, '12000', '2027-06-20')
    expect(goal.requiredMonthlySavingMinor).toBe(200_000) // 6 months
    const listed = await listGoals(scopeA, '2027-03-15')
    expect(listed[0]?.requiredMonthlySavingMinor).toBe(400_000) // 3 months left
    // Target month reached: 0 months left → null (documented divide-by-zero).
    expect((await listGoals(scopeA, '2027-06-20'))[0]?.requiredMonthlySavingMinor).toBeNull()
    // Far past the target: still null, never a negative per-month amount.
    expect((await listGoals(scopeA, '2028-01-01'))[0]?.requiredMonthlySavingMinor).toBeNull()
  })

  test('end of the CURRENT month is 0 months left → null (pinned as implemented)', async () => {
    const endOfMonth = await makeGoal(scopeA, '12000', '2026-12-31')
    expect(endOfMonth.requiredMonthlySavingMinor).toBeNull()
    // Day-of-month is irrelevant: the first of this month behaves the same.
    const midOfMonth = await makeGoal(scopeB, '12000', '2026-12-16')
    expect(midOfMonth.requiredMonthlySavingMinor).toBeNull()
  })

  test('next month leaves exactly 1 month, whatever the day', async () => {
    for (const targetDate of ['2027-01-01', '2027-01-31']) {
      const goal = await makeGoal(scopeA, '12000', targetDate)
      expect(goal.requiredMonthlySavingMinor, targetDate).toBe(1_200_000)
    }
  })

  test('a leap-Feb target and 30/31-day months: the divisor is calendar months only', async () => {
    // Dec 2026 → Feb 2028 = 14 months (target day is a real leap day).
    const leap = await makeGoal(scopeA, '12000', '2028-02-29')
    expect(leap.requiredMonthlySavingMinor).toBe(85_715) // ceil(1_200_000/14)
    // Dec → Apr = 4 months across a 30-day month; ceil(1_200_000/4) exact.
    const april = await makeGoal(scopeB, '12000', '2027-04-30')
    expect(april.requiredMonthlySavingMinor).toBe(300_000)
    // Dec → Jul = 7 months ending on the 31st; ceil(1_200_000/7).
    const july = await makeGoal(scopeA, '12000', '2027-07-31')
    expect(july.requiredMonthlySavingMinor).toBe(171_429)
  })
})

describe('entries on non-editable goals and withdrawal edges', () => {
  test('an ARCHIVED goal refuses add and withdraw (CONFLICT), like achieved', async () => {
    const goal = await makeGoal(scopeA, '5000', '2027-06-20')
    await archiveGoal(scopeA, { id: goal.id }, T1)
    const add = await appErrorOf(
      addGoalEntry(scopeA, { goalId: goal.id, amount: '100', date: '2026-12-16' }, NOW),
    )
    expect(add.code).toBe('CONFLICT')
    expect(add.message).toContain('archived')
    const withdraw = await appErrorOf(
      withdrawGoalEntry(scopeA, { goalId: goal.id, amount: '100', date: '2026-12-16' }, NOW),
    )
    expect(withdraw.code).toBe('CONFLICT')
    expect(await savedOf(scopeA, goal.id)).toBe(0)
    expect(await goalRevisions(scopeA)).toEqual(['create', 'delete'])
  })

  test('a withdrawal on a goal with NO entries overdraws from zero and stays integer-exact', async () => {
    const goal = await makeGoal(scopeA, '1000', '2027-06-20') // target 100_000
    const overdrawn = await withdrawGoalEntry(
      scopeA,
      { goalId: goal.id, amount: '100', date: '2026-12-16' },
      NOW,
    )
    expect(overdrawn.savedMinor).toBe(-10_000)
    expect(overdrawn.remainingMinor).toBe(110_000)
    expect(overdrawn.progressPercent).toBe(-0.1)
    expect(overdrawn.entryCount).toBe(1)
    // The recomputed requirement grows with the overdraw: ceil(110_000/6).
    expect(overdrawn.requiredMonthlySavingMinor).toBe(18_334)
    expect(await savedOf(scopeA, goal.id)).toBe(-10_000) // signed row in SQL
  })

  test('withdraw exactly to zero: saved 0, remaining back to target, requirement restored', async () => {
    const goal = await makeGoal(scopeA, '12000', '2027-06-20')
    await addGoalEntry(scopeA, { goalId: goal.id, amount: '2000', date: '2026-12-16' }, NOW)
    const zero = await withdrawGoalEntry(
      scopeA,
      { goalId: goal.id, amount: '2000', date: '2026-12-17' },
      NOW,
    )
    expect(zero).toMatchObject({
      savedMinor: 0,
      remainingMinor: 1_200_000,
      entryCount: 2,
      requiredMonthlySavingMinor: 200_000,
      progressPercent: 0,
    })
  })

  test('duplicate entries are allowed and sum exactly (goals are not one-per-month settings)', async () => {
    const goal = await makeGoal(scopeA, '5000')
    const input = { goalId: goal.id, amount: '100', date: '2026-12-16' }
    await addGoalEntry(scopeA, input, NOW)
    await addGoalEntry(scopeA, input, NOW) // same amount AND same date
    const listed = await listGoals(scopeA, '2026-12-15')
    expect(listed[0]).toMatchObject({ savedMinor: 20_000, entryCount: 2 })
  })

  test('ceiling amounts stay exact safe integers through the SQL SUM', async () => {
    // The WIRE ceiling is parseAmount's 13 rupee digits (₹9,999,999,999,999.99
    // = 999_999_999_999_999 paise); the column allows MAX_AMOUNT_MINOR, but no
    // input reaches it — this is the largest amount any caller can produce.
    const ceiling = 999_999_999_999_999
    const goal = await makeGoal(scopeA, '9999999999999.99')
    expect(goal.targetMinor).toBe(ceiling)
    const funded = await addGoalEntry(
      scopeA,
      { goalId: goal.id, amount: '9999999999999.99', date: '2026-12-16' },
      NOW,
    )
    expect(Number.isSafeInteger(funded.savedMinor)).toBe(true)
    expect(funded.savedMinor).toBe(ceiling)
    expect(funded.progressPercent).toBe(1)
    expect(funded.requiredMonthlySavingMinor).toBe(0) // fully funded
    const halved = await withdrawGoalEntry(
      scopeA,
      { goalId: goal.id, amount: '4999999999999.99', date: '2026-12-17' },
      NOW,
    )
    expect(halved.savedMinor).toBe(500_000_000_000_000)
    expect(Number.isSafeInteger(halved.savedMinor)).toBe(true)
  })

  test('entry notes and dates: empty note stores NULL; leap-day past dates ok, fake dates refused', async () => {
    const goal = await makeGoal(scopeA, '5000')
    const blank = await addGoalEntry(
      scopeA,
      { goalId: goal.id, amount: '100', date: '2024-02-29', note: '   ' }, // past leap day
      NOW,
    )
    expect(blank.entryCount).toBe(1)
    const [row] = await db
      .select({ note: goalEntries.note, date: goalEntries.date })
      .from(goalEntries)
      .where(and(eq(goalEntries.userId, userA), eq(goalEntries.goalId, goal.id)))
    expect(row?.note).toBeNull() // whitespace-only note → NULL column
    expect(row?.date).toBe('2024-02-29')
    const badLeap = await appErrorOf(
      addGoalEntry(scopeA, { goalId: goal.id, amount: '100', date: '2027-02-29' }, NOW),
    )
    expect(badLeap.code).toBe('VALIDATION') // 2027 is not a leap year
    const badMonth = await appErrorOf(
      addGoalEntry(scopeA, { goalId: goal.id, amount: '100', date: '2026-13-01' }, NOW),
    )
    expect(badMonth.code).toBe('VALIDATION')
  })
})

describe('AC11.3 sharpened: entries never touch transactions, even existing ones', () => {
  test('a full add/withdraw cycle next to a pre-existing transaction writes no transaction rows or revisions', async () => {
    // A real transaction exists BEFORE any goal activity.
    const food = await createCategory(
      scopeA,
      { name: 'Food', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
    const txn = await createTransaction(
      scopeA,
      { kind: 'expense', amount: '250', date: '2026-12-10', categoryId: food.id },
      NOW,
    )
    const goal = await makeGoal(scopeA, '5000', '2027-06-20')
    await addGoalEntry(scopeA, { goalId: goal.id, amount: '1000', date: '2026-12-16' }, NOW)
    await addGoalEntry(scopeA, { goalId: goal.id, amount: '500', date: '2026-12-17' }, NOW)
    await withdrawGoalEntry(scopeA, { goalId: goal.id, amount: '250', date: '2026-12-18' }, NOW)

    // The ledger row is untouched: same id, same count — nothing was created.
    const [ledger] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(transactions)
      .where(eq(transactions.userId, userA))
    expect(ledger?.count).toBe(1)
    const [stillThere] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.userId, userA), eq(transactions.id, txn.id)))
    expect(stillThere?.id).toBe(txn.id)

    // …and the entry cycle writes NO new 'transaction' revisions: the only
    // transaction revision is the pre-existing ledger row's own create.
    const transactionRevisions = await db
      .select({ entityType: entityRevisions.entityType })
      .from(entityRevisions)
      .where(
        and(
          eq(entityRevisions.userId, userA),
          eq(entityRevisions.entityType, 'transaction'),
        ),
      )
    expect(transactionRevisions).toHaveLength(1)
    // The goal cycle's revisions are exactly: 1 goal create + 3 entries.
    const revisionRows = await db
      .select({ entityType: entityRevisions.entityType })
      .from(entityRevisions)
      .where(eq(entityRevisions.userId, userA))
    expect(revisionRows.filter((row) => row.entityType === 'goal_entry')).toHaveLength(3)
    expect(revisionRows.filter((row) => row.entityType === 'savings_goal')).toHaveLength(1)
  })
})

describe('archive-after-achieve idempotency', () => {
  test('archiving an achieved goal twice leaves exactly one delete revision and keeps entries', async () => {
    const goal = await makeGoal(scopeA, '5000', '2027-06-20')
    await addGoalEntry(scopeA, { goalId: goal.id, amount: '100', date: '2026-12-16' }, NOW)
    await achieveGoal(scopeA, { id: goal.id }, T1)
    const archived = await archiveGoal(scopeA, { id: goal.id }, T2)
    const again = await archiveGoal(scopeA, { id: goal.id }, T3)
    expect(archived.status).toBe('archived')
    expect(again.status).toBe('archived')
    expect(await goalRevisions(scopeA)).toEqual(['create', 'update', 'delete'])
    // Cleanup cannot resurrect editability: entries stay refused.
    const entry = await appErrorOf(
      addGoalEntry(scopeA, { goalId: goal.id, amount: '100', date: '2026-12-19' }, NOW),
    )
    expect(entry.code).toBe('CONFLICT')
    const edit = await appErrorOf(updateGoal(scopeA, { id: goal.id, name: 'X' }, NOW))
    expect(edit.code).toBe('CONFLICT')
    expect(await savedOf(scopeA, goal.id)).toBe(10_000) // entries survive the archive
  })
})

describe('two-user isolation (ADR-0004)', () => {
  test('user B cannot list, fund, or drain user A’s goal — even with the real id', async () => {
    const goal = await makeGoal(scopeA, '5000')
    await addGoalEntry(scopeA, { goalId: goal.id, amount: '100', date: '2026-12-16' }, NOW)
    expect(await listGoals(scopeB, '2026-12-15')).toHaveLength(0)
    const attempts = [
      () => addGoalEntry(scopeB, { goalId: goal.id, amount: '100', date: '2026-12-16' }, NOW),
      () => withdrawGoalEntry(scopeB, { goalId: goal.id, amount: '100', date: '2026-12-16' }, NOW),
      () => archiveGoal(scopeB, { id: goal.id }, NOW),
      () => achieveGoal(scopeB, { id: goal.id }, NOW),
      () => addGoalEntry(scopeB, { goalId: crypto.randomUUID(), amount: '1', date: '2026-12-16' }, NOW),
    ]
    for (const attempt of attempts) {
      const error = await appErrorOf(attempt())
      expect(error.code).toBe('NOT_FOUND')
    }
    expect(await savedOf(scopeA, goal.id)).toBe(10_000) // untouched
  })
})
