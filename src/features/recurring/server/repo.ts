/**
 * Recurring repository — the ONLY file that queries recurring_rules,
 * recurring_occurrences and the users run-stamp column (Architecture §3).
 * Every user-data statement goes through `ownedFilter` / `ownedValues`
 * (ADR-0004) — with one deliberate exception documented on
 * `listUserIdsWithActiveRules` below. Business rules live in materialize.ts
 * and service.ts.
 */
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
} from 'drizzle-orm'
import type { ExtractTablesWithRelations } from 'drizzle-orm'
import type {
  NodePgDatabase,
  NodePgQueryResultHKT,
} from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { investmentReportingFor } from '../../../db/reporting'
import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  categories,
  entityRevisions,
  recurringOccurrences,
  recurringRules,
  users,
} from '../../../db/schema'
import { RECURRING_RULE_ENTITY } from '../../../db/schema/revisions'
import type * as schema from '../../../db/schema'

export type RecurringRuleRow = typeof recurringRules.$inferSelect
export type NewRecurringRule = Omit<
  typeof recurringRules.$inferInsert,
  'userId'
>
export type RevisionRow = typeof entityRevisions.$inferSelect
export type NewRevision = Omit<typeof entityRevisions.$inferInsert, 'userId'>

/** Same generic instantiation as the transactions repo's write handle. */
export type TransactionWrite = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>
type DbExecutor = NodePgDatabase<typeof schema> | TransactionWrite

/** A rule row joined with its category's display snapshot. */
export interface RecurringRuleWithCategory {
  rule: RecurringRuleRow
  isInvestment: boolean
  /** Non-null in practice: category deletes are RESTRICTed while referenced. */
  category: {
    id: string
    name: string
    color: string
    icon: string
    isInvestment: boolean
  } | null
}

// Projections use the current default. Once posted, each occurrence has
// its own snapshot, independent of subsequent category changes.
const investmentRule = sql<boolean>`(
  ${recurringRules.kind} = 'expense' and coalesce(${categories.isInvestment}, false)
  and ${investmentReportingFor(recurringRules.userId)}
)`

/** Shared projection: the rule row plus its category snapshot. */
const withCategory = {
  isInvestment: investmentRule,
  rule: recurringRules,
  category: {
    id: categories.id,
    name: categories.name,
    color: categories.color,
    icon: categories.icon,
    isInvestment: categories.isInvestment,
  },
}

/** The user columns the materialiser needs: zone for "today" and the stamp. */
export interface UserRunState {
  timeZone: string
  lastRunOn: string | null
}

export async function getUserRunState(
  scope: Scope,
): Promise<UserRunState | undefined> {
  const [row] = await db
    .select({ timeZone: users.timeZone, lastRunOn: users.lastRecurringRunOn })
    .from(users)
    // The scope IS the user row: users has no user_id column for owned(),
    // so id = scope.userId is the ownership filter here.
    .where(eq(users.id, scope.userId))
    .limit(1)
  return row
}

/**
 * The materialiser's input set (Architecture §6): ACTIVE rules only —
 * paused/cancelled generate nothing — and never trashed ones (a soft-deleted
 * rule keeps status='active', so deleted_at IS NULL is part of the filter).
 */
export async function listActiveRules(
  scope: Scope,
): Promise<RecurringRuleRow[]> {
  return db
    .select()
    .from(recurringRules)
    .where(
      ownedFilter(
        recurringRules,
        scope,
        eq(recurringRules.status, 'active'),
        isNull(recurringRules.deletedAt),
      ),
    )
    .orderBy(asc(recurringRules.startDate), asc(recurringRules.id))
}

export interface NewOccurrenceValues {
  ruleId: string
  dueDate: string
  amountMinor: number
  currency: string
}

/**
 * The POSTED occurrences in a half-open due-date range: ledger rows whose
 * transaction_id is set (ADR-0007). This is the calendar's dedupe set — an
 * occurrence with a posted transaction must never ALSO appear as a
 * projection. Deliberately no join to transactions: the ledger row is the
 * truth, so a transaction that was later trashed keeps its occurrence
 * "posted" and the calendar never resurrects it as a projection.
 */
export async function listPostedOccurrences(
  scope: Scope,
  filters: { start: string; endExclusive: string },
): Promise<Array<{ ruleId: string; dueDate: string }>> {
  return db
    .select({
      ruleId: recurringOccurrences.ruleId,
      dueDate: recurringOccurrences.dueDate,
    })
    .from(recurringOccurrences)
    .where(
      ownedFilter(
        recurringOccurrences,
        scope,
        isNotNull(recurringOccurrences.transactionId),
        gte(recurringOccurrences.dueDate, filters.start),
        lt(recurringOccurrences.dueDate, filters.endExclusive),
      ),
    )
    .orderBy(
      asc(recurringOccurrences.ruleId),
      asc(recurringOccurrences.dueDate),
    )
}

/**
 * Ledger-first insert (ADR-0007): ON CONFLICT (rule_id, due_date) DO NOTHING
 * RETURNING — a returned row is the ticket to post one transaction in the
 * caller's database transaction; undefined means "already generated".
 */
export async function insertOccurrence(
  scope: Scope,
  values: NewOccurrenceValues,
  tx: TransactionWrite,
): Promise<{ id: string } | undefined> {
  const [row] = await tx
    .insert(recurringOccurrences)
    .values(
      ownedValues(scope, {
        id: crypto.randomUUID(),
        ruleId: values.ruleId,
        dueDate: values.dueDate,
        amountMinor: values.amountMinor,
        currency: values.currency,
      }),
    )
    .onConflictDoNothing({
      target: [recurringOccurrences.ruleId, recurringOccurrences.dueDate],
    })
    .returning({ id: recurringOccurrences.id })
  return row
}

/**
 * Links the freshly posted transaction to its ledger row. Runs in the SAME
 * database transaction, so `transaction_id` is null only inside the
 * not-yet-committed window (recurring.ts).
 */
export async function linkOccurrenceTransaction(
  scope: Scope,
  occurrenceId: string,
  transactionId: string,
  tx: TransactionWrite,
): Promise<void> {
  await tx
    .update(recurringOccurrences)
    .set({ transactionId })
    .where(
      ownedFilter(
        recurringOccurrences,
        scope,
        eq(recurringOccurrences.id, occurrenceId),
      ),
    )
}

/**
 * Clears a generated transaction's ledger link (ADR-0007: the ledger row
 * REMAINS, so the occurrence is never regenerated even after the user
 * purges the transaction). Called by the transactions service's purge path
 * inside its own write transaction.
 */
export async function clearTransactionLink(
  scope: Scope,
  transactionId: string,
  tx: TransactionWrite,
): Promise<void> {
  await tx
    .update(recurringOccurrences)
    .set({ transactionId: null })
    .where(
      ownedFilter(
        recurringOccurrences,
        scope,
        eq(recurringOccurrences.transactionId, transactionId),
      ),
    )
}

/** Stamps the user's day (Architecture §6): written once per run, at the end. */
export async function stampLastRun(scope: Scope, day: string): Promise<void> {
  await db
    .update(users)
    .set({ lastRecurringRunOn: day })
    // The scope IS the user row (see getUserRunState).
    .where(eq(users.id, scope.userId))
}

/**
 * Clears the user's day stamp (ADR-0008): called whenever a rule mutation
 * CHANGES what is due today — a rule created or resumed with today's first
 * occurrence, or a schedule edit (frequency / start_date / end_date) that
 * can create, move or end today's run. Without this, the freshness hook
 * would short-circuit on this morning's stamp and the new occurrence would
 * only post TOMORROW (AC5.2/AC5.5). Runs inside the mutation's write
 * transaction; NULL reads as "not run today" in materializeForUser, so the
 * user's next request re-runs the materialiser, and the ledger's unique
 * (rule_id, due_date) keeps the extra run from duplicating anything.
 */
export async function clearRunStamp(
  scope: Scope,
  tx: TransactionWrite,
): Promise<void> {
  await tx
    .update(users)
    .set({ lastRecurringRunOn: null })
    // The scope IS the user row (see getUserRunState).
    .where(eq(users.id, scope.userId))
}

/**
 * The ONE deliberate cross-user read in the feature (ADR-0008): the cron
 * route and `pnpm recurring:run` need the set of users that have active
 * rules. Returns bare ids — no PII — and every materialise it feeds runs
 * strictly inside one user's Scope, one user at a time.
 */
export async function listUserIdsWithActiveRules(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: recurringRules.userId })
    .from(recurringRules)
    .where(
      and(
        eq(recurringRules.status, 'active'),
        isNull(recurringRules.deletedAt),
      ),
    )
  return rows.map((row) => row.userId)
}

/* ------------------------------------------------------------------ *
 * Rules service queries and mutations (task 4.4). Same ownership
 * discipline as above; the service layer decides what each result means.
 * ------------------------------------------------------------------ */

export interface RuleListFilters {
  /** Omit for every live rule regardless of status. */
  status?: RecurringRuleRow['status']
  /** Hard cap for the rules list; omit for full scans (the projection). */
  limit?: number
  investmentsOnly?: boolean
}

/** Live (non-trashed) rules with their category snapshot, stable order. */
export async function listRulesWithCategory(
  scope: Scope,
  filters: RuleListFilters = {},
  executor: DbExecutor = db,
): Promise<RecurringRuleWithCategory[]> {
  return (
    executor
      .select(withCategory)
      .from(recurringRules)
      // Composite ownership join: (category_id, user_id) pairs only (ADR-0004).
      .leftJoin(
        categories,
        and(
          eq(categories.id, recurringRules.categoryId),
          eq(categories.userId, recurringRules.userId),
        ),
      )
      .where(
        ownedFilter(
          recurringRules,
          scope,
          isNull(recurringRules.deletedAt),
          filters.investmentsOnly ? investmentRule : undefined,
          filters.status
            ? eq(recurringRules.status, filters.status)
            : undefined,
        ),
      )
      .orderBy(asc(recurringRules.startDate), asc(recurringRules.id))
      .limit(filters.limit ?? 500)
  )
}

/** One owned rule with its category snapshot, trashed ones included. */
export async function findRuleWithCategoryById(
  scope: Scope,
  id: string,
  executor: DbExecutor = db,
): Promise<RecurringRuleWithCategory | undefined> {
  const [row] = await executor
    .select(withCategory)
    .from(recurringRules)
    .leftJoin(
      categories,
      and(
        eq(categories.id, recurringRules.categoryId),
        eq(categories.userId, recurringRules.userId),
      ),
    )
    .where(ownedFilter(recurringRules, scope, eq(recurringRules.id, id)))
    .limit(1)
  return row
}

/** Row lock held to the end of the write transaction (edit/delete races). */
export async function lockRuleById(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
): Promise<RecurringRuleRow | undefined> {
  const [row] = await tx
    .select()
    .from(recurringRules)
    .where(ownedFilter(recurringRules, scope, eq(recurringRules.id, id)))
    .for('update')
  return row
}

export async function insertRule(
  scope: Scope,
  values: NewRecurringRule,
  tx: TransactionWrite,
): Promise<RecurringRuleRow> {
  const [row] = await tx
    .insert(recurringRules)
    .values(ownedValues(scope, values))
    .returning()
  if (!row) throw new Error('recurring_rules insert returned no row')
  return row
}

export async function updateRuleById(
  scope: Scope,
  id: string,
  changes: Partial<NewRecurringRule> & Pick<NewRecurringRule, 'updatedAt'>,
  tx: TransactionWrite,
): Promise<RecurringRuleRow | undefined> {
  const [row] = await tx
    .update(recurringRules)
    .set(changes)
    .where(ownedFilter(recurringRules, scope, eq(recurringRules.id, id)))
    .returning()
  return row
}

/** Soft delete (ADR-0015): only reachable when the ledger is empty (AC5.10). */
export async function softDeleteRuleById(
  scope: Scope,
  id: string,
  deletedAt: Date,
  tx: TransactionWrite,
): Promise<boolean> {
  const [row] = await tx
    .update(recurringRules)
    .set({ deletedAt, updatedAt: deletedAt })
    .where(ownedFilter(recurringRules, scope, eq(recurringRules.id, id)))
    .returning({ id: recurringRules.id })
  return row !== undefined
}

/** Ledger rows generated for one rule — the AC5.10 delete-guard count. */
export async function countOccurrencesByRule(
  scope: Scope,
  ruleId: string,
  executor: DbExecutor = db,
): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::integer` })
    .from(recurringOccurrences)
    .where(
      ownedFilter(
        recurringOccurrences,
        scope,
        eq(recurringOccurrences.ruleId, ruleId),
      ),
    )
  return row?.count ?? 0
}

/** Ledger counts for many rules at once (the list's occurrenceCount). */
export async function occurrenceCountsByRule(
  scope: Scope,
  ruleIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (ruleIds.length === 0) return map
  const rows = await db
    .select({
      ruleId: recurringOccurrences.ruleId,
      count: sql<number>`count(*)::integer`,
    })
    .from(recurringOccurrences)
    .where(
      ownedFilter(
        recurringOccurrences,
        scope,
        inArray(recurringOccurrences.ruleId, ruleIds),
      ),
    )
    .groupBy(recurringOccurrences.ruleId)
  for (const row of rows) map.set(row.ruleId, row.count)
  return map
}

/** Live rules matching the filter — the list's `total`. */
export async function countRules(
  scope: Scope,
  filters: RuleListFilters,
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::integer` })
    .from(recurringRules)
    .leftJoin(
      categories,
      and(
        eq(categories.id, recurringRules.categoryId),
        eq(categories.userId, recurringRules.userId),
      ),
    )
    .where(
      ownedFilter(
        recurringRules,
        scope,
        isNull(recurringRules.deletedAt),
        filters.investmentsOnly ? investmentRule : undefined,
        filters.status ? eq(recurringRules.status, filters.status) : undefined,
      ),
    )
  return row?.count ?? 0
}

/**
 * ALL rules referencing a category, trashed ones included — the AC2.4
 * DELETE guard. The composite foreign key is ON DELETE RESTRICT, so even a
 * cancelled or soft-deleted rule row physically blocks the delete; counting
 * everything here gives the friendly CONFLICT before the database error.
 */
export async function countRulesByCategory(
  scope: Scope,
  categoryId: string,
  executor: DbExecutor = db,
): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::integer` })
    .from(recurringRules)
    .where(
      ownedFilter(
        recurringRules,
        scope,
        eq(recurringRules.categoryId, categoryId),
      ),
    )
  return row?.count ?? 0
}

/**
 * ACTIVE, non-trashed rules referencing a category — the AC2.4 ARCHIVE
 * guard: archiving is blocked only while a rule still generates from the
 * category; cancelled or trashed rules may keep the reference.
 */
export async function countActiveRulesByCategory(
  scope: Scope,
  categoryId: string,
  executor: DbExecutor = db,
): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::integer` })
    .from(recurringRules)
    .where(
      ownedFilter(
        recurringRules,
        scope,
        eq(recurringRules.categoryId, categoryId),
        eq(recurringRules.status, 'active'),
        isNull(recurringRules.deletedAt),
      ),
    )
  return row?.count ?? 0
}

/** One revision row, inside the same transaction as its mutation (ADR-0015). */
export async function writeRevision(
  scope: Scope,
  values: Omit<NewRevision, 'id'>,
  tx: TransactionWrite,
): Promise<void> {
  await tx
    .insert(entityRevisions)
    .values(ownedValues(scope, { ...values, id: crypto.randomUUID() }))
}

/* ------------------------------------------------------------------ *
 * Edit history and Trash (task 8.5, AC14.1/AC14.2). Same ownership
 * discipline as above; the service caps and shapes the results.
 * ------------------------------------------------------------------ */

/** One rule's revision history, newest first (ADR-0015), capped. */
export async function listRuleRevisions(
  scope: Scope,
  ruleId: string,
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
        eq(entityRevisions.entityType, RECURRING_RULE_ENTITY),
        eq(entityRevisions.entityId, ruleId),
      ),
    )
    .orderBy(desc(entityRevisions.createdAt), desc(entityRevisions.id))
    .limit(limit)
}

/** Hard delete of a trashed rule (Trash purge); guarded by the service. */
export async function deleteRuleById(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
): Promise<boolean> {
  const [row] = await tx
    .delete(recurringRules)
    .where(ownedFilter(recurringRules, scope, eq(recurringRules.id, id)))
    .returning({ id: recurringRules.id })
  return row !== undefined
}

/** Trashed rules (deleted_at set), newest deletion first, with snapshot. */
export async function listDeletedRulesWithCategory(
  scope: Scope,
  limit: number,
  executor: DbExecutor = db,
): Promise<RecurringRuleWithCategory[]> {
  return executor
    .select(withCategory)
    .from(recurringRules)
    .leftJoin(
      categories,
      and(
        eq(categories.id, recurringRules.categoryId),
        eq(categories.userId, recurringRules.userId),
      ),
    )
    .where(
      ownedFilter(recurringRules, scope, isNotNull(recurringRules.deletedAt)),
    )
    .orderBy(desc(recurringRules.deletedAt), asc(recurringRules.id))
    .limit(limit)
}

/**
 * Serialize rule writes per user (same shape as the transactions repo):
 * the advisory lock is taken even when the user has no rules yet, so
 * concurrent mutations line up instead of racing on the same rows. Hold the
 * lock through commit.
 */
export function inWriteTransaction<T>(
  scope: Scope,
  run: (tx: TransactionWrite) => Promise<T>,
): Promise<T> {
  async function locked(tx: TransactionWrite): Promise<T> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`recurring:${scope.userId}`}::text, 0))`,
    )
    return run(tx)
  }
  return db.transaction(locked, { isolationLevel: 'read committed' })
}
