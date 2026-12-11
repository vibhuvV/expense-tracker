/**
 * Transactions repository — the ONLY file that queries the transactions,
 * tags, transaction_tags and entity_revisions tables (Architecture §3).
 * Every statement goes through `ownedFilter` / `ownedValues`
 * (src/db/owned.ts); there is no unscoped query here. Business rules live in
 * service.ts.
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
  type ExtractTablesWithRelations,
  type SQL,
} from 'drizzle-orm'
import type {
  NodePgDatabase,
  NodePgQueryResultHKT,
} from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  categories,
  entityRevisions,
  tags,
  transactionTags,
  transactions,
} from '../../../db/schema'
import type * as schema from '../../../db/schema'

export type TransactionRow = typeof transactions.$inferSelect
export type NewTransaction = Omit<typeof transactions.$inferInsert, 'userId'>
export type TagRow = typeof tags.$inferSelect
export type RevisionRow = typeof entityRevisions.$inferSelect
export type NewRevision = Omit<typeof entityRevisions.$inferInsert, 'userId'>

export type TransactionWrite = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>
type DbExecutor = NodePgDatabase<typeof schema> | TransactionWrite

/** A transaction row joined with its category's display snapshot. */
export interface TransactionWithCategory {
  transaction: TransactionRow
  /** Non-null in practice: category deletes are RESTRICTed while referenced. */
  category: { id: string; name: string; color: string; icon: string } | null
}

/** Shared projection: the transaction row plus its category snapshot. */
const withCategory = {
  transaction: transactions,
  category: {
    id: categories.id,
    name: categories.name,
    color: categories.color,
    icon: categories.icon,
  },
}

/** One decode of the opaque page cursor (see service.ts for encoding). */
export interface PageCursor {
  /** Sort value of the last row seen: a date (list) or ISO timestamp (trash). */
  value: string
  id: string
}

export interface ListFilters {
  month?: { start: string; endExclusive: string }
  kind?: TransactionRow['kind']
  categoryId?: string
  tags?: string[]
  q?: string
  /** true = generated only, false = manual only, undefined = both. */
  recurring?: boolean
  /** Trash mode: only deleted rows, newest deletion first. */
  onlyDeleted?: boolean
  cursor?: PageCursor
  limit: number
}

/** Escapes LIKE wildcards so `q` is a literal case-insensitive contains. */
function escapeLikePattern(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_')
}

/**
 * Rows after `cursor` in the page order: (date, id) DESC for the live list,
 * (deleted_at, id) DESC for trash. Postgres row comparison is the stable
 * keyset — rows inserted after a page was read land relative to the cursor,
 * never shift it.
 */
function cursorCondition(onlyDeleted: boolean, cursor: PageCursor): SQL {
  return onlyDeleted
    ? sql`(${transactions.deletedAt}, ${transactions.id}) < (${cursor.value}, ${cursor.id})`
    : sql`(${transactions.date}, ${transactions.id}) < (${cursor.value}, ${cursor.id})`
}

/** The list/trash page: transaction rows with their category snapshot. */
export async function listRows(
  scope: Scope,
  filters: ListFilters,
  executor: DbExecutor = db,
): Promise<TransactionWithCategory[]> {
  const conditions: Array<SQL | undefined> = [
    filters.onlyDeleted
      ? isNotNull(transactions.deletedAt)
      : isNull(transactions.deletedAt),
    filters.month
      ? and(
          sql`${transactions.date} >= ${filters.month.start}`,
          sql`${transactions.date} < ${filters.month.endExclusive}`,
        )
      : undefined,
    filters.kind ? eq(transactions.kind, filters.kind) : undefined,
    filters.categoryId
      ? eq(transactions.categoryId, filters.categoryId)
      : undefined,
    filters.q
      ? sql`${transactions.notes} ILIKE ${`%${escapeLikePattern(filters.q)}%`}`
      : undefined,
    filters.recurring === true
      ? isNotNull(transactions.recurringRuleId)
      : filters.recurring === false
        ? isNull(transactions.recurringRuleId)
        : undefined,
    // AND semantics: every listed tag must be on the transaction.
    ...(filters.tags ?? []).map(
      (tag) => sql`EXISTS (
        SELECT 1 FROM ${transactionTags}
        JOIN ${tags} ON ${tags.id} = ${transactionTags.tagId}
        WHERE ${transactionTags.transactionId} = ${transactions.id}
          AND lower(${tags.name}) = ${tag.toLowerCase()}
      )`,
    ),
    filters.cursor
      ? cursorCondition(filters.onlyDeleted ?? false, filters.cursor)
      : undefined,
  ]
  return (
    executor
      .select(withCategory)
      .from(transactions)
      // Composite ownership join: (category_id, user_id) pairs only (ADR-0004).
      .leftJoin(
        categories,
        and(
          eq(categories.id, transactions.categoryId),
          eq(categories.userId, transactions.userId),
        ),
      )
      .where(ownedFilter(transactions, scope, ...conditions))
      .orderBy(
        filters.onlyDeleted
          ? desc(transactions.deletedAt)
          : desc(transactions.date),
        desc(transactions.id),
      )
      .limit(filters.limit)
  )
}

/** One owned transaction with its category snapshot, or undefined. */
export async function findById(
  scope: Scope,
  id: string,
  executor: DbExecutor = db,
): Promise<TransactionWithCategory | undefined> {
  const [row] = await executor
    .select(withCategory)
    .from(transactions)
    .leftJoin(
      categories,
      and(
        eq(categories.id, transactions.categoryId),
        eq(categories.userId, transactions.userId),
      ),
    )
    .where(ownedFilter(transactions, scope, eq(transactions.id, id)))
    .limit(1)
  return row
}

/** Row lock held to the end of the write transaction (edit/delete races). */
export async function lockById(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
): Promise<TransactionRow | undefined> {
  const [row] = await tx
    .select()
    .from(transactions)
    .where(ownedFilter(transactions, scope, eq(transactions.id, id)))
    .for('update')
  return row
}

export async function insertTransaction(
  scope: Scope,
  values: NewTransaction,
  tx: TransactionWrite,
): Promise<TransactionRow> {
  const [row] = await tx
    .insert(transactions)
    .values(ownedValues(scope, values))
    .returning()
  if (!row) throw new Error('transactions insert returned no row')
  return row
}

export async function updateById(
  scope: Scope,
  id: string,
  changes: Partial<NewTransaction> & Pick<NewTransaction, 'updatedAt'>,
  tx: TransactionWrite,
): Promise<TransactionRow | undefined> {
  const [row] = await tx
    .update(transactions)
    .set(changes)
    .where(ownedFilter(transactions, scope, eq(transactions.id, id)))
    .returning()
  return row
}

/** Hard delete (Trash purge); tag links die with the row via ON DELETE CASCADE. */
export async function deleteById(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
): Promise<boolean> {
  const [row] = await tx
    .delete(transactions)
    .where(ownedFilter(transactions, scope, eq(transactions.id, id)))
    .returning({ id: transactions.id })
  return row !== undefined
}

/**
 * Creates any missing tag rows and returns ALL rows for the given names
 * (existing + new). `ON CONFLICT DO NOTHING` without a target covers the
 * expression index (user_id, lower(name)) — Drizzle's typed conflict target
 * only accepts plain columns. Race-safe: the select runs after the insert.
 */
export async function findOrCreateTagsByName(
  scope: Scope,
  names: string[],
  tx: TransactionWrite,
): Promise<TagRow[]> {
  if (names.length === 0) return []
  await tx
    .insert(tags)
    .values(
      names.map((name) =>
        ownedValues(scope, { id: crypto.randomUUID(), name }),
      ),
    )
    .onConflictDoNothing()
  return tx
    .select()
    .from(tags)
    .where(
      ownedFilter(
        tags,
        scope,
        or(
          ...names.map(
            (name) => sql`lower(${tags.name}) = ${name.toLowerCase()}`,
          ),
        ),
      ),
    )
}

/**
 * Tag names for the given transaction ids, sorted case-insensitively so the
 * DTO order is deterministic across pages and reloads.
 */
export async function tagsForTransactions(
  scope: Scope,
  transactionIds: string[],
  executor: DbExecutor = db,
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>()
  if (transactionIds.length === 0) return map
  const rows = await executor
    .select({
      transactionId: transactionTags.transactionId,
      name: tags.name,
    })
    .from(transactionTags)
    .innerJoin(tags, eq(tags.id, transactionTags.tagId))
    .where(
      ownedFilter(
        transactionTags,
        scope,
        inArray(transactionTags.transactionId, transactionIds),
      ),
    )
    .orderBy(asc(sql`lower(${tags.name})`), asc(tags.name))
  for (const row of rows) {
    const names = map.get(row.transactionId) ?? []
    names.push(row.name)
    map.set(row.transactionId, names)
  }
  return map
}

/** Replaces the link set for one transaction inside a write transaction. */
export async function setTransactionTags(
  scope: Scope,
  transactionId: string,
  tagIds: string[],
  tx: TransactionWrite,
): Promise<void> {
  await tx
    .delete(transactionTags)
    .where(
      ownedFilter(
        transactionTags,
        scope,
        eq(transactionTags.transactionId, transactionId),
        tagIds.length > 0
          ? notInArray(transactionTags.tagId, tagIds)
          : undefined,
      ),
    )
  if (tagIds.length > 0) {
    await tx
      .insert(transactionTags)
      .values(
        tagIds.map((tagId) =>
          ownedValues(scope, {
            id: crypto.randomUUID(),
            transactionId,
            tagId,
          }),
        ),
      )
      // The natural key (transaction_id, tag_id) makes re-runs idempotent.
      .onConflictDoNothing()
  }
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

/** A transaction's history, newest first (AC3.5). */
export async function listRevisions(
  scope: Scope,
  entityType: string,
  entityId: string,
): Promise<RevisionRow[]> {
  return db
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
}

/**
 * Serialize transaction writes per user (same shape as the categories
 * repo): the advisory lock is taken even when the user has no rows yet, so
 * concurrent creates/updates/purges line up instead of racing on the same
 * rows. Hold the lock through commit.
 */
export function inWriteTransaction<T>(
  scope: Scope,
  run: (tx: TransactionWrite) => Promise<T>,
): Promise<T> {
  async function locked(tx: TransactionWrite): Promise<T> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`transactions:${scope.userId}`}::text, 0))`,
    )
    return run(tx)
  }
  return db.transaction(locked, { isolationLevel: 'read committed' })
}
