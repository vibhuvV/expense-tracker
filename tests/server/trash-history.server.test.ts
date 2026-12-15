/**
 * Phase 8 edit-history and Trash (task 8.5, AC14.1–AC14.3) against a real
 * PostgreSQL: revision read models for rules, budgets, goals and accounts
 * (newest first, user-scoped), the restore paths (rule back to its prior
 * status and projections pick it up; goal back in the list; account back in
 * the totals; budget back in the month view), the purge guards (a goal with
 * entries and an account with snapshots are refused; a trashed rule and an
 * archived budget hard-delete) and the per-feature Trash lists with their
 * canRestore/canPurge flags. Two-user isolation for every new read model
 * and mutation (ADR-0004). Transactions already had its own history/Trash
 * (Phase 3) and is NOT covered here.
 *
 * `now` is injected into every mutation (no clock mocking); NOW is mid-day
 * so the IST day (default zone) is the 15th, LATER two months on.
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
  entityRevisions,
  netWorthAccounts,
  netWorthSnapshots,
  recurringOccurrences,
  recurringRules,
  savingsGoals as goals,
  users,
} from '../../src/db/schema'
import {
  archiveCategory,
  createCategory,
  unarchiveCategory,
} from '../../src/features/categories/server/service'
import {
  listBudgetRevisions,
  listBudgetTrash,
  listForMonth,
  purgeBudget,
  removeBudget,
  restoreBudget,
  setBudget,
} from '../../src/features/budgets/server/service'
import {
  achieveGoal,
  addGoalEntry,
  archiveGoal,
  createGoal,
  listGoalRevisions,
  listGoalTrash,
  listGoals,
  purgeGoal,
  unarchiveGoal,
} from '../../src/features/goals/server/service'
import {
  archiveAccount,
  createAccount,
  getCurrentView,
  listAccountRevisions,
  listAccountTrash,
  purgeAccount,
  unarchiveAccount,
  upsertSnapshots,
} from '../../src/features/net-worth/server/service'
import {
  cancelRule,
  createRule,
  deleteRule,
  listRuleRevisions,
  listRuleTrash,
  listRules,
  pauseRule,
  purgeRule,
  restoreRule,
} from '../../src/features/recurring/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z') // IST day 2026-07-15
const TODAY = '2026-07-15'
const LATER = new Date('2026-09-20T10:30:00.000Z') // IST day 2026-09-20
const LATER_TODAY = '2026-09-20'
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

/** A rule through the service, anchored on the 20th and never due at NOW. */
function createRuleFixture(scope: Scope, categoryId: string) {
  return createRule(
    scope,
    {
      kind: 'expense',
      title: 'Rent',
      amountMinor: 2_400_000,
      categoryId,
      frequency: 'monthly',
      startDate: '2026-05-20',
    },
    NOW,
  )
}

/** Hard-sets deleted_at (crafting states the service guards refuse). */
async function trashRuleDirect(ruleId: string, when: Date): Promise<void> {
  await db
    .update(recurringRules)
    .set({ deletedAt: when })
    .where(eq(recurringRules.id, ruleId))
}

async function goal(
  scope: Scope,
  name: string,
  target = '5000',
): Promise<string> {
  const created = await createGoal(scope, { name, target }, NOW)
  return created.id
}

async function account(scope: Scope, name: string): Promise<string> {
  const created = await createAccount(
    scope,
    { name, type: 'asset', kind: 'bank' },
    NOW,
  )
  return created.id
}

/** Newest-first actions of one entity's revisions, via the service. */
async function revisionActions(
  scope: Scope,
  list: (scope: Scope, input: unknown) => Promise<Array<{ action: string }>>,
  id: string,
): Promise<string[]> {
  return (await list(scope, { id })).map((revision) => revision.action)
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope
let catA = ''

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('history-a@example.test', 'User A')
  userB = await insertUser('history-b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  catA = await category(scopeA, 'Food A')
})

describe('recurring rules: history, restore, purge, trash', () => {
  test('restore round-trips a deleted rule into the list (AC14.1/AC14.3)', async () => {
    const rule = await createRuleFixture(scopeA, catA)
    await deleteRule(scopeA, { id: rule.id }, NOW_NEXT)
    expect(await listRules(scopeA, {}, TODAY)).toEqual({ items: [], total: 0 })

    const restored = await restoreRule(
      scopeA,
      { id: rule.id },
      new Date(NOW.getTime() + 2),
    )
    expect(restored).toMatchObject({ id: rule.id, status: 'active' })
    const list = await listRules(scopeA, {}, TODAY)
    expect(list.total).toBe(1)
    expect(list.items[0]?.id).toBe(rule.id)

    const rows = await db
      .select({ action: entityRevisions.action })
      .from(entityRevisions)
      .where(
        and(
          eq(entityRevisions.entityType, 'recurring_rule'),
          eq(entityRevisions.entityId, rule.id),
        ),
      )
      .orderBy(entityRevisions.createdAt, entityRevisions.id)
    expect(rows.map((row) => row.action)).toEqual([
      'create',
      'delete',
      'restore',
    ])
  })

  test('a restored ACTIVE rule never backfills and projections pick it up (AC14.3)', async () => {
    const rule = await createRuleFixture(scopeA, catA)
    await deleteRule(scopeA, { id: rule.id }, NOW)
    // Pretend the freshness hook already ran "today" (at LATER): the restore
    // must clear the stamp so the next request re-runs the materialiser.
    await db
      .update(users)
      .set({ lastRecurringRunOn: LATER_TODAY })
      .where(eq(users.id, userA))

    const restored = await restoreRule(scopeA, { id: rule.id }, LATER)
    expect(restored.status).toBe('active')

    const [row] = await db
      .select()
      .from(recurringRules)
      .where(eq(recurringRules.id, rule.id))
    if (!row) throw new Error('rule row missing')
    // Generation restarted from the restore day (2026-07-15 → 2026-09-20):
    // May–September history is never regenerated (A5, Architecture §6).
    expect(row.generateFromDate).toBe(LATER_TODAY)
    expect(row.deletedAt).toBeNull()
    const [stamp] = await db
      .select({ lastRunOn: users.lastRecurringRunOn })
      .from(users)
      .where(eq(users.id, userA))
    expect(stamp?.lastRunOn).toBeNull()

    const result = await materializeForUser(scopeA, LATER)
    expect(result.transactionsCreated).toBe(1) // only the 09-20 occurrence
    const [stampAfter] = await db
      .select({ lastRunOn: users.lastRecurringRunOn })
      .from(users)
      .where(eq(users.id, userA))
    expect(stampAfter?.lastRunOn).toBe(LATER_TODAY)
  })

  test('a paused rule restores paused, without moving generate_from_date', async () => {
    const rule = await createRuleFixture(scopeA, catA)
    await pauseRule(scopeA, { id: rule.id }, NOW)
    await deleteRule(scopeA, { id: rule.id }, NOW_NEXT)

    const restored = await restoreRule(scopeA, { id: rule.id }, LATER)
    expect(restored.status).toBe('paused')
    expect(restored.pausedOn).toBe(TODAY)
    const [row] = await db
      .select()
      .from(recurringRules)
      .where(eq(recurringRules.id, rule.id))
    if (!row) throw new Error('rule row missing')
    expect(row.generateFromDate).toBe(TODAY) // untouched: paused generates nothing
  })

  test('a cancelled rule stays terminal: restore refused, trash cannot restore', async () => {
    const rule = await createRuleFixture(scopeA, catA)
    await cancelRule(scopeA, { id: rule.id }, NOW)
    await trashRuleDirect(rule.id, NOW_NEXT) // craft the impossible state

    const error = await appErrorOf(
      restoreRule(scopeA, { id: rule.id }, NOW_NEXT),
    )
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })

    const trash = await listRuleTrash(scopeA)
    const item = trash.find((entry) => entry.entityId === rule.id)
    expect(item).toMatchObject({
      entityType: 'recurring_rule',
      canRestore: false,
      canPurge: true,
    })
  })

  test('revision read model: newest first with the persisted diffs (AC14.2)', async () => {
    const rule = await createRuleFixture(scopeA, catA)
    const created = await createRuleFixture(scopeA, catA)
    await deleteRule(scopeA, { id: created.id }, NOW_NEXT)
    await restoreRule(scopeA, { id: created.id }, new Date(NOW.getTime() + 2))

    const revisions = await listRuleRevisions(scopeA, { id: created.id })
    expect(revisions.map((revision) => revision.action)).toEqual([
      'restore',
      'delete',
      'create',
    ])
    expect(revisions[0]?.diff.deletedAt).toEqual({
      before: NOW_NEXT.toISOString(),
      after: null,
    })
    expect(revisions[1]?.diff.deletedAt).toEqual({
      before: null,
      after: NOW_NEXT.toISOString(),
    })
    expect(revisions[2]?.diff.title).toEqual({ before: null, after: 'Rent' })
    // The untouched rule's history is its own (per-entity scoping).
    expect(await revisionActions(scopeA, listRuleRevisions, rule.id)).toEqual([
      'create',
    ])
    // User B gets an empty list on user A's rule — never a leak (ADR-0004).
    expect(await listRuleRevisions(scopeB, { id: created.id })).toEqual([])
  })

  test('purge guards: live refused, ledger occurrences refused, trashed hard-deletes', async () => {
    const live = await createRuleFixture(scopeA, catA)
    const purgeLive = await appErrorOf(purgeRule(scopeA, { id: live.id }))
    expect(purgeLive).toMatchObject({ code: 'CONFLICT', status: 409 })

    // AC5.10 re-asserted even on a crafted trashed row with occurrences.
    const withLedger = await createRuleFixture(scopeA, catA)
    await materializeForUser(scopeA, NOW) // posts nothing (anchored on the 20th)…
    // …so force one ledger row the way the materialiser would.
    await db.insert(recurringOccurrences).values({
      id: crypto.randomUUID(),
      userId: userA,
      ruleId: withLedger.id,
      dueDate: TODAY,
      amountMinor: 2_400_000,
      currency: 'INR',
    })
    await trashRuleDirect(withLedger.id, NOW)
    const purgeLedger = await appErrorOf(
      purgeRule(scopeA, { id: withLedger.id }),
    )
    expect(purgeLedger).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(purgeLedger.message).toContain('1 ledger occurrence')

    const trashed = await createRuleFixture(scopeA, catA)
    await deleteRule(scopeA, { id: trashed.id }, NOW_NEXT)
    expect(await purgeRule(scopeA, { id: trashed.id })).toEqual({
      id: trashed.id,
    })
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(recurringRules)
      .where(eq(recurringRules.id, trashed.id))
    expect(count?.count).toBe(0)
    // History outlives the purge (ADR-0015, revisions never cascade).
    expect(
      await revisionActions(scopeA, listRuleRevisions, trashed.id),
    ).toEqual(['delete', 'create'])
  })

  test('trash list: newest deletion first, flags correct, user-scoped', async () => {
    const first = await createRuleFixture(scopeA, catA)
    const second = await createRuleFixture(scopeA, catA)
    await deleteRule(scopeA, { id: first.id }, NOW)
    await deleteRule(scopeA, { id: second.id }, NOW_NEXT)

    const trash = await listRuleTrash(scopeA)
    expect(trash.map((item) => item.entityId)).toEqual([second.id, first.id])
    expect(trash[0]).toMatchObject({
      entityType: 'recurring_rule',
      label: 'Rent',
      deletedAt: NOW_NEXT.toISOString(),
      canRestore: true,
      canPurge: true,
    })
    expect(await listRuleTrash(scopeB)).toEqual([])
  })

  test('two-user isolation on restore and purge (ADR-0004)', async () => {
    const rule = await createRuleFixture(scopeA, catA)
    await deleteRule(scopeA, { id: rule.id }, NOW)

    const restoreError = await appErrorOf(
      restoreRule(scopeB, { id: rule.id }, NOW),
    )
    expect(restoreError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    const purgeError = await appErrorOf(purgeRule(scopeB, { id: rule.id }))
    expect(purgeError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    const [row] = await db
      .select()
      .from(recurringRules)
      .where(eq(recurringRules.id, rule.id))
    if (!row) throw new Error('rule row missing')
    expect(row.deletedAt).not.toBeNull() // untouched by user B
  })
})

describe('budgets: history, restore, purge, trash', () => {
  test('restore puts the row back into the month view (AC14.1/AC14.3)', async () => {
    const budget = await setBudget(
      scopeA,
      { categoryId: catA, amount: '5000' },
      NOW,
    )
    await removeBudget(scopeA, { categoryId: catA }, NOW_NEXT)
    expect(
      (await listForMonth(scopeA, { month: '2026-07' })).budgets,
    ).toHaveLength(0)

    const restored = await restoreBudget(
      scopeA,
      { id: budget.id },
      new Date(NOW.getTime() + 2),
    )
    expect(restored).toMatchObject({
      id: budget.id,
      amountMinor: 500_000,
      archivedAt: null,
    })
    const month = await listForMonth(scopeA, { month: '2026-07' })
    expect(month.budgets).toHaveLength(1)
    expect(month.budgets[0]).toMatchObject({
      id: budget.id,
      budgetMinor: 500_000,
    })

    const actions = await revisionActions(
      scopeA,
      listBudgetRevisions,
      budget.id,
    )
    expect(actions).toEqual(['restore', 'delete', 'create'])
    expect(await listBudgetRevisions(scopeB, { id: budget.id })).toEqual([])
  })

  test('restore and purge refuse live rows; purge hard-deletes archived ones', async () => {
    const budget = await setBudget(
      scopeA,
      { categoryId: catA, amount: '5000' },
      NOW,
    )

    const restoreLive = await appErrorOf(
      restoreBudget(scopeA, { id: budget.id }, NOW),
    )
    expect(restoreLive).toMatchObject({ code: 'CONFLICT', status: 409 })
    const purgeLive = await appErrorOf(purgeBudget(scopeA, { id: budget.id }))
    expect(purgeLive).toMatchObject({ code: 'CONFLICT', status: 409 })

    await removeBudget(scopeA, { categoryId: catA }, NOW_NEXT)
    expect(await purgeBudget(scopeA, { id: budget.id })).toEqual({
      id: budget.id,
    })
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(budgetsTable)
      .where(eq(budgetsTable.id, budget.id))
    expect(count?.count).toBe(0)
    // History outlives the purge (ADR-0015).
    expect(
      await revisionActions(scopeA, listBudgetRevisions, budget.id),
    ).toEqual(['delete', 'create'])
  })

  test('trash list: canRestore follows the category state, canPurge always true', async () => {
    const budget = await setBudget(
      scopeA,
      { categoryId: catA, amount: '5000' },
      NOW,
    )
    await removeBudget(scopeA, { categoryId: catA }, NOW_NEXT)

    let trash = await listBudgetTrash(scopeA)
    expect(trash).toHaveLength(1)
    expect(trash[0]).toMatchObject({
      entityType: 'budget',
      entityId: budget.id,
      label: 'Food A',
      deletedAt: NOW_NEXT.toISOString(),
      canRestore: true,
      canPurge: true,
    })

    // An archived CATEGORY makes the restore pointless (AC8.6) — flagged.
    await archiveCategory(scopeA, { id: catA }, new Date(NOW.getTime() + 2))
    trash = await listBudgetTrash(scopeA)
    expect(trash[0]?.canRestore).toBe(false)
    const error = await appErrorOf(
      restoreBudget(scopeA, { id: budget.id }, LATER),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(await listBudgetTrash(scopeB)).toEqual([])
  })

  test('category archived AFTER the budget: refused → unarchive → restore succeeds (interplay)', async () => {
    // The full arc the flag test above stops short of: the budget is in
    // Trash, the CATEGORY is archived afterwards, the restore is refused…
    const budget = await setBudget(
      scopeA,
      { categoryId: catA, amount: '5000' },
      NOW,
    )
    await removeBudget(scopeA, { categoryId: catA }, NOW_NEXT)
    await archiveCategory(scopeA, { id: catA }, new Date(NOW.getTime() + 2))
    const refused = await appErrorOf(
      restoreBudget(scopeA, { id: budget.id }, LATER),
    )
    expect(refused).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect((await listBudgetTrash(scopeA))[0]?.canRestore).toBe(false)

    // …unarchiving the category flips the flag and UNBLOCKS the restore —
    // the refusal must never have mutated the archived budget row.
    await unarchiveCategory(scopeA, { id: catA }, LATER)
    const trash = await listBudgetTrash(scopeA)
    expect(trash).toHaveLength(1)
    expect(trash[0]).toMatchObject({ entityId: budget.id, canRestore: true })
    await restoreBudget(scopeA, { id: budget.id }, LATER)

    const month = await listForMonth(scopeA, { month: '2026-07' })
    expect(month.budgets).toHaveLength(1)
    expect(month.budgets[0]).toMatchObject({
      id: budget.id,
      budgetMinor: 500_000,
    })

    // The revision chain records the whole sequence, newest first.
    expect(
      await revisionActions(scopeA, listBudgetRevisions, budget.id),
    ).toEqual(['restore', 'delete', 'create'])
  })

  test('two-user isolation on restore, purge and revisions (ADR-0004)', async () => {
    const budget = await setBudget(
      scopeA,
      { categoryId: catA, amount: '5000' },
      NOW,
    )
    await removeBudget(scopeA, { categoryId: catA }, NOW_NEXT)

    const restoreError = await appErrorOf(
      restoreBudget(scopeB, { id: budget.id }, NOW),
    )
    expect(restoreError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    const purgeError = await appErrorOf(purgeBudget(scopeB, { id: budget.id }))
    expect(purgeError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    expect(await listBudgetRevisions(scopeB, { id: budget.id })).toEqual([])
  })
})

describe('goals: history, unarchive, purge, trash', () => {
  test('unarchive round-trips an archived goal into the list, progress intact (AC14.3)', async () => {
    const goalId = await goal(scopeA, 'Laptop')
    await addGoalEntry(scopeA, { goalId, amount: '2000', date: TODAY }, NOW)
    await archiveGoal(scopeA, { id: goalId }, NOW_NEXT)

    const restored = await unarchiveGoal(
      scopeA,
      { id: goalId },
      new Date(NOW.getTime() + 2),
    )
    expect(restored).toMatchObject({
      id: goalId,
      status: 'active',
      savedMinor: 200_000,
      entryCount: 1,
    })
    const list = await listGoals(scopeA, TODAY)
    expect(list.find((item) => item.id === goalId)?.status).toBe('active')
  })

  test('an archived-while-achieved goal restores to achieved (prior status from the log)', async () => {
    const goalId = await goal(scopeA, 'Emergency fund')
    await achieveGoal(scopeA, { id: goalId }, NOW)
    await archiveGoal(scopeA, { id: goalId }, NOW_NEXT)

    const restored = await unarchiveGoal(
      scopeA,
      { id: goalId },
      new Date(NOW.getTime() + 2),
    )
    expect(restored.status).toBe('achieved')
  })

  test('unarchive refuses live goals and writes a restore revision', async () => {
    const goalId = await goal(scopeA, 'Bike')
    const error = await appErrorOf(unarchiveGoal(scopeA, { id: goalId }, NOW))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })

    await archiveGoal(scopeA, { id: goalId }, NOW_NEXT)
    await unarchiveGoal(scopeA, { id: goalId }, new Date(NOW.getTime() + 2))
    // Entry revisions are a DIFFERENT entity type and never pollute the
    // goal's history (AC14.2 per-entity scoping).
    const revisions = await listGoalRevisions(scopeA, { id: goalId })
    expect(revisions.map((revision) => revision.action)).toEqual([
      'restore',
      'delete',
      'create',
    ])
    expect(await listGoalRevisions(scopeB, { id: goalId })).toEqual([])
  })

  test('purge guards: entries refuse (AC11.2), entry-less archived deletes', async () => {
    const withEntries = await goal(scopeA, 'Trip')
    await addGoalEntry(
      scopeA,
      { goalId: withEntries, amount: '500', date: TODAY },
      NOW,
    )
    await archiveGoal(scopeA, { id: withEntries }, NOW_NEXT)
    const refused = await appErrorOf(purgeGoal(scopeA, { id: withEntries }))
    expect(refused).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(refused.message).toContain('1 entry')

    const entryless = await goal(scopeA, 'Empty')
    await archiveGoal(scopeA, { id: entryless }, NOW_NEXT)
    expect(await purgeGoal(scopeA, { id: entryless })).toEqual({
      id: entryless,
    })

    const live = await goal(scopeA, 'Live')
    const purgeLive = await appErrorOf(purgeGoal(scopeA, { id: live }))
    expect(purgeLive).toMatchObject({ code: 'CONFLICT', status: 409 })
  })

  test('trash list: flags follow the entry counts, user-scoped', async () => {
    const withEntries = await goal(scopeA, 'Trip')
    const entryless = await goal(scopeA, 'Empty')
    await addGoalEntry(
      scopeA,
      { goalId: withEntries, amount: '500', date: TODAY },
      NOW,
    )
    await archiveGoal(scopeA, { id: withEntries }, NOW_NEXT)
    await archiveGoal(scopeA, { id: entryless }, new Date(NOW.getTime() + 2))

    const trash = await listGoalTrash(scopeA)
    expect(trash.map((item) => item.entityId)).toEqual([entryless, withEntries])
    expect(trash[0]).toMatchObject({
      entityType: 'savings_goal',
      label: 'Empty',
      deletedAt: new Date(NOW.getTime() + 2).toISOString(),
      canRestore: true,
      canPurge: true,
    })
    expect(trash[1]).toMatchObject({ canPurge: false, canRestore: true })
    expect(await listGoalTrash(scopeB)).toEqual([])
  })

  test('two-user isolation on unarchive, purge and revisions (ADR-0004)', async () => {
    const goalId = await goal(scopeA, 'Isolated')
    await archiveGoal(scopeA, { id: goalId }, NOW)

    const unarchiveError = await appErrorOf(
      unarchiveGoal(scopeB, { id: goalId }, NOW),
    )
    expect(unarchiveError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    const purgeError = await appErrorOf(purgeGoal(scopeB, { id: goalId }))
    expect(purgeError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    const [row] = await db.select().from(goals).where(eq(goals.id, goalId))
    if (!row) throw new Error('goal row missing')
    expect(row.status).toBe('archived')
    expect(await listGoalRevisions(scopeB, { id: goalId })).toEqual([])
  })
})

describe('net-worth accounts: history, unarchive, purge, trash', () => {
  test('unarchive returns the account to the current totals (AC14.1/AC14.3)', async () => {
    const accountId = await account(scopeA, 'Bank')
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId, balance: '100000' }] },
      NOW,
    )
    await archiveAccount(scopeA, { id: accountId }, NOW_NEXT)
    const whileArchived = await getCurrentView(scopeA, NOW_NEXT)
    expect(whileArchived.totals).toHaveLength(0) // archived: out of the totals

    const restored = await unarchiveAccount(
      scopeA,
      { id: accountId },
      new Date(NOW.getTime() + 2),
    )
    expect(restored).toMatchObject({ id: accountId, archivedAt: null })
    const view = await getCurrentView(scopeA, new Date(NOW.getTime() + 2))
    expect(view.totals[0]).toMatchObject({
      currency: 'INR',
      assetsMinor: 10_000_000,
      netMinor: 10_000_000,
    })
  })

  test('unarchive refuses live accounts and writes a restore revision', async () => {
    const accountId = await account(scopeA, 'Cash')
    const error = await appErrorOf(
      unarchiveAccount(scopeA, { id: accountId }, NOW),
    )
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })

    await archiveAccount(scopeA, { id: accountId }, NOW_NEXT)
    await unarchiveAccount(
      scopeA,
      { id: accountId },
      new Date(NOW.getTime() + 2),
    )
    const revisions = await listAccountRevisions(scopeA, { id: accountId })
    expect(revisions.map((revision) => revision.action)).toEqual([
      'restore',
      'delete',
      'create',
    ])
    expect(await listAccountRevisions(scopeB, { id: accountId })).toEqual([])
  })

  test('purge guards: snapshots refuse (RESTRICT FK), snapshot-less deletes', async () => {
    const withSnapshots = await account(scopeA, 'Brokerage')
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: withSnapshots, balance: '250' }] },
      NOW,
    )
    await archiveAccount(scopeA, { id: withSnapshots }, NOW_NEXT)
    const refused = await appErrorOf(
      purgeAccount(scopeA, { id: withSnapshots }),
    )
    expect(refused).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(refused.message).toContain('1 snapshot')
    const [stillThere] = await db
      .select()
      .from(netWorthSnapshots)
      .where(eq(netWorthSnapshots.accountId, withSnapshots))
    expect(stillThere?.accountId).toBe(withSnapshots) // history untouched

    const entryless = await account(scopeA, 'Pocket')
    await archiveAccount(scopeA, { id: entryless }, NOW_NEXT)
    expect(await purgeAccount(scopeA, { id: entryless })).toEqual({
      id: entryless,
    })
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(netWorthAccounts)
      .where(eq(netWorthAccounts.id, entryless))
    expect(count?.count).toBe(0)

    const live = await account(scopeA, 'Live')
    const purgeLive = await appErrorOf(purgeAccount(scopeA, { id: live }))
    expect(purgeLive).toMatchObject({ code: 'CONFLICT', status: 409 })
  })

  test('trash list: flags follow the snapshot counts, user-scoped', async () => {
    const withSnapshots = await account(scopeA, 'Brokerage')
    const entryless = await account(scopeA, 'Pocket')
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: withSnapshots, balance: '250' }] },
      NOW,
    )
    await archiveAccount(scopeA, { id: withSnapshots }, NOW_NEXT)
    await archiveAccount(scopeA, { id: entryless }, new Date(NOW.getTime() + 2))

    const trash = await listAccountTrash(scopeA)
    expect(trash.map((item) => item.entityId)).toEqual([
      entryless,
      withSnapshots,
    ])
    expect(trash[0]).toMatchObject({
      entityType: 'net_worth_account',
      label: 'Pocket',
      deletedAt: new Date(NOW.getTime() + 2).toISOString(),
      canRestore: true,
      canPurge: true,
    })
    expect(trash[1]).toMatchObject({ canPurge: false, canRestore: true })
    expect(await listAccountTrash(scopeB)).toEqual([])
  })

  test('two-user isolation on unarchive, purge and revisions (ADR-0004)', async () => {
    const accountId = await account(scopeA, 'Isolated')
    await archiveAccount(scopeA, { id: accountId }, NOW)

    const unarchiveError = await appErrorOf(
      unarchiveAccount(scopeB, { id: accountId }, NOW),
    )
    expect(unarchiveError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    const purgeError = await appErrorOf(purgeAccount(scopeB, { id: accountId }))
    expect(purgeError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    const [row] = await db
      .select()
      .from(netWorthAccounts)
      .where(eq(netWorthAccounts.id, accountId))
    if (!row) throw new Error('account row missing')
    expect(row.archivedAt).not.toBeNull()
    expect(await listAccountRevisions(scopeB, { id: accountId })).toEqual([])
  })
})
