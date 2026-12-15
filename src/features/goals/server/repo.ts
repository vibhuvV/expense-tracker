/**
 * Goals repository — the ONLY file that queries the savings_goals and
 * goal_entries tables (Architecture §3). Every statement goes through
 * `ownedFilter` / `ownedValues` (src/db/owned.ts); there is no unscoped
 * query here. Business rules live in service.ts.
 *
 * Progress is aggregated by PostgreSQL: one owned grouped SUM over
 * goal_entries (`SUM(amount_minor)::bigint` — signed deposits/withdrawals)
 * plus `COUNT(*)::int` per goal; the goal rows join it left (a goal with no
 * entries is saved 0). Entries NEVER touch the transactions table (AC11.3).
 */
import { asc, desc, eq, sql } from 'drizzle-orm'
import type { ExtractTablesWithRelations } from 'drizzle-orm'
import type {
  NodePgDatabase,
  NodePgQueryResultHKT,
} from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  entityRevisions,
  goalEntries,
  savingsGoals,
  users,
} from '../../../db/schema'
import type * as schema from '../../../db/schema'

export type GoalRow = typeof savingsGoals.$inferSelect
export type NewGoal = Omit<typeof savingsGoals.$inferInsert, 'userId'>
export type GoalEntryRow = typeof goalEntries.$inferSelect
export type NewGoalEntry = Omit<typeof goalEntries.$inferInsert, 'userId'>
export type RevisionRow = typeof entityRevisions.$inferSelect
export type NewRevision = Omit<typeof entityRevisions.$inferInsert, 'userId'>

export type GoalWrite = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>
type DbExecutor = NodePgDatabase<typeof schema> | GoalWrite

/** The user's time zone — the service stamps "today" there (ADR-0006). */
export async function getUserTimeZone(
  scope: Scope,
): Promise<string | undefined> {
  const [row] = await db
    .select({ timeZone: users.timeZone })
    .from(users)
    // The scope IS the user row: users has no user_id column for owned().
    .where(eq(users.id, scope.userId))
    .limit(1)
  return row?.timeZone
}

/** One goal's aggregated progress: signed entry sum and entry count. */
export interface GoalProgressRow {
  goalId: string
  savedMinor: number
  entryCount: number
}

/**
 * All of the user's goals, newest first. Deliberately unpaginated — a
 * deviation from the cursor-pagination convention, recorded in the phase
 * summary: goals are a hand-curated handful, unlike transaction-scale
 * lists. If real usage grows the list, add the cursor convention rather
 * than an invisible cap.
 */
export async function listGoals(
  scope: Scope,
  executor: DbExecutor = db,
): Promise<GoalRow[]> {
  return executor
    .select()
    .from(savingsGoals)
    .where(ownedFilter(savingsGoals, scope))
    .orderBy(desc(savingsGoals.createdAt), asc(savingsGoals.id))
}

/** Signed entry sum + count per goal for the user's entries. */
export async function listProgressByGoal(
  scope: Scope,
): Promise<Map<string, GoalProgressRow>> {
  const rows = await db
    .select({
      goalId: goalEntries.goalId,
      savedMinor: sql<number>`sum(${goalEntries.amountMinor})::bigint`,
      entryCount: sql<number>`count(*)::int`,
    })
    .from(goalEntries)
    .where(ownedFilter(goalEntries, scope))
    .groupBy(goalEntries.goalId)
  return new Map(rows.map((row) => [row.goalId, row]))
}

export async function findGoalById(
  scope: Scope,
  id: string,
  executor: DbExecutor = db,
): Promise<GoalRow | undefined> {
  const [row] = await executor
    .select()
    .from(savingsGoals)
    .where(ownedFilter(savingsGoals, scope, eq(savingsGoals.id, id)))
    .limit(1)
  return row
}

/** Row lock inside a write transaction (edit/archive/achieve/entries). */
export async function lockGoalById(
  scope: Scope,
  id: string,
  tx: GoalWrite,
): Promise<GoalRow | undefined> {
  const [row] = await tx
    .select()
    .from(savingsGoals)
    .where(ownedFilter(savingsGoals, scope, eq(savingsGoals.id, id)))
    .for('update')
  return row
}

export async function updateGoalById(
  scope: Scope,
  id: string,
  changes: Partial<
    Pick<NewGoal, 'name' | 'targetMinor' | 'targetDate' | 'status'>
  > &
    Pick<NewGoal, 'updatedAt'>,
  tx: GoalWrite,
): Promise<GoalRow | undefined> {
  const [row] = await tx
    .update(savingsGoals)
    .set(changes)
    .where(ownedFilter(savingsGoals, scope, eq(savingsGoals.id, id)))
    .returning()
  return row
}

export async function insertGoal(
  scope: Scope,
  values: NewGoal,
  tx: GoalWrite,
): Promise<GoalRow> {
  const rows = await tx
    .insert(savingsGoals)
    .values(ownedValues(scope, values))
    .returning()
  if (!rows[0]) throw new Error('savings_goals insert returned no row')
  return rows[0]
}

export async function insertEntry(
  scope: Scope,
  values: NewGoalEntry,
  tx: GoalWrite,
): Promise<GoalEntryRow> {
  const rows = await tx
    .insert(goalEntries)
    .values(ownedValues(scope, values))
    .returning()
  if (!rows[0]) throw new Error('goal_entries insert returned no row')
  return rows[0]
}

export async function writeRevision(
  scope: Scope,
  values: Omit<NewRevision, 'userId' | 'id'>,
  tx: GoalWrite,
): Promise<void> {
  await tx
    .insert(entityRevisions)
    .values(ownedValues(scope, { id: crypto.randomUUID(), ...values }))
}

/* ------------------------------------------------------------------ *
 * Edit history and Trash (task 8.5, AC14.1/AC14.2). Same ownership
 * discipline as above; the service caps and shapes the results.
 * ------------------------------------------------------------------ */

/** One entity's revision history, newest first (ADR-0015), capped. The
 * entity type is a parameter because this feature writes TWO ('savings_goal'
 * and 'goal_entry') and the goal history shows only the goal's own. */
export async function listRevisions(
  scope: Scope,
  entityType: string,
  entityId: string,
  limit: number,
  executor: DbExecutor = db,
): Promise<RevisionRow[]> {
  return executor
    .select()
    .from(entityRevisions)
    .where(
      ownedFilter(
        entityRevisions,
        scope,
        eq(entityRevisions.entityType, entityType),
        eq(entityRevisions.entityId, entityId),
      ),
    )
    .orderBy(desc(entityRevisions.createdAt), desc(entityRevisions.id))
    .limit(limit)
}

/** The AC11.2 purge-guard count: entries reference the goal (RESTRICT FK). */
export async function countEntriesByGoal(
  scope: Scope,
  goalId: string,
  executor: DbExecutor = db,
): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(goalEntries)
    .where(ownedFilter(goalEntries, scope, eq(goalEntries.goalId, goalId)))
  return row?.count ?? 0
}

/** Hard delete of an entry-less archived goal; guarded by the service. */
export async function deleteGoalById(
  scope: Scope,
  id: string,
  tx: GoalWrite,
): Promise<boolean> {
  const [row] = await tx
    .delete(savingsGoals)
    .where(ownedFilter(savingsGoals, scope, eq(savingsGoals.id, id)))
    .returning({ id: savingsGoals.id })
  return row !== undefined
}

/**
 * Trashed goals (status 'archived'), newest archive first. There is no
 * archived_at column: archived goals cannot be edited, re-achieved or
 * receive entries (assertEditable), so updatedAt still IS the archive
 * instant — the Trash reads it as the deletion date.
 */
export async function listArchivedGoals(
  scope: Scope,
  limit: number,
  executor: DbExecutor = db,
): Promise<GoalRow[]> {
  return executor
    .select()
    .from(savingsGoals)
    .where(
      ownedFilter(savingsGoals, scope, eq(savingsGoals.status, 'archived')),
    )
    .orderBy(desc(savingsGoals.updatedAt), asc(savingsGoals.id))
    .limit(limit)
}

/** One goal's aggregated progress, inside a write transaction (fresh after
 * an entry insert). */
export async function goalProgress(
  scope: Scope,
  goalId: string,
  tx: GoalWrite,
): Promise<GoalProgressRow> {
  const [row] = await tx
    .select({
      goalId: goalEntries.goalId,
      savedMinor: sql<number>`coalesce(sum(${goalEntries.amountMinor}), 0)::bigint`,
      entryCount: sql<number>`count(*)::int`,
    })
    .from(goalEntries)
    .where(ownedFilter(goalEntries, scope, eq(goalEntries.goalId, goalId)))
    .groupBy(goalEntries.goalId)
  return row ?? { goalId, savedMinor: 0, entryCount: 0 }
}

/**
 * Serialize goal writes per user, even when that user has no rows to lock
 * (same shape as the other features' write transactions).
 */
export function inWriteTransaction<T>(
  scope: Scope,
  run: (tx: GoalWrite) => Promise<T>,
): Promise<T> {
  return db.transaction(
    async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`goals:${scope.userId}`}::text, 0))`,
      )
      return run(tx)
    },
    { isolationLevel: 'read committed' },
  )
}
