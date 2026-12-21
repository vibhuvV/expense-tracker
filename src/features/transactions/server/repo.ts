/**
 * Transactions repository — the ONLY file that queries the transactions,
 * tags, transaction_tags and entity_revisions tables (Architecture §3).
 * Every statement goes through `ownedFilter` / `ownedValues`
 * (src/db/owned.ts); there is no unscoped query here. Business rules live in
 * service.ts. It imports only src/db and drizzle-orm, like every repository.
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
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
  isContribution,
  isSpending,
  spendingMinor,
} from '../../../db/reporting'
import {
  categories,
  entityRevisions,
  paymentCards,
  recurringRules,
  tags,
  transactionTags,
  transactions,
} from '../../../db/schema'
import type * as schema from '../../../db/schema'
import { likeContains } from '../../../lib/like'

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

/** A transaction row joined with its category snapshot and card name. */
export interface TransactionWithCategory {
  /**
   * The card's current name. Null for Cash & Bank rows; transfers and card
   * purchases always have one (their card is RESTRICTed from deletion).
   */
  cardName: string | null
  transaction: TransactionRow
  isContribution: boolean
  /** Non-null in practice: category deletes are RESTRICTed while referenced. */
  category: { id: string; name: string; color: string; icon: string } | null
}

/** The category's display snapshot carried on every read. */
const categorySnapshot = {
  id: categories.id,
  name: categories.name,
  color: categories.color,
  icon: categories.icon,
}

/**
 * Composite ownership joins (parent_id, user_id) — ADR-0004. A row can only
 * name a category or a card that belongs to the same user, so neither join
 * can ever reach another user's row.
 */
const joinCategory = and(
  eq(categories.id, transactions.categoryId),
  eq(categories.userId, transactions.userId),
)
const joinCard = and(
  eq(paymentCards.id, transactions.cardId),
  eq(paymentCards.userId, transactions.userId),
)

/** Shared projection: the transaction row, its category snapshot and card name. */
const withCategory = {
  isContribution,
  cardName: paymentCards.name,
  transaction: transactions,
  category: categorySnapshot,
}

/** One decode of the opaque page cursor (see service.ts for encoding). */
export interface PageCursor {
  /** Sort value of the last row seen: a date (list) or ISO timestamp (trash). */
  value: string
  id: string
}

export interface ListFilters {
  month?: { start: string; endExclusive: string }
  /** Inclusive day bounds (Phase 8 from/to); either side may be absent. */
  dateFrom?: string
  dateTo?: string
  /**
   * The three method buckets partition every row (ADR-0018): `card` is an
   * explicit method, `unknown` is an expense that was never assigned one,
   * and `cash_bank` is everything else — including legacy income rows
   * without a stored method, which income's database check reads as
   * Cash & Bank.
   */
  paymentMethod?: 'cash_bank' | 'card' | 'unknown'
  /** Only rows paid with, or repaying, this card. */
  cardId?: string
  kind?: TransactionRow['kind']
  reportingClassification?: 'spending' | 'investment'
  /**
   * Union IN-list of category ids (Phase 8 multi-select); the singular
   * deep-link alias is folded in by the service. Empty/absent = no filter.
   */
  categoryIds?: string[]
  tags?: string[]
  q?: string
  searchCardNames?: boolean
  /** true = generated only, false = manual only, undefined = both. */
  recurring?: boolean
  /** Trash mode: only deleted rows, newest deletion first. */
  onlyDeleted?: boolean
  /** Inclusive paise bounds (Phase 8 amount filters); either may be absent. */
  amountMinMinor?: number
  amountMaxMinor?: number
  cursor?: PageCursor
  limit: number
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

/**
 * The filter legs shared by the paginated list, Trash and the CSV export
 * (task 8.2), so the three surfaces can never drift: one place owns the
 * month/range/kind/payment/category/search/tag/amount/recurring semantics.
 * Ownership is added by each caller through `ownedFilter`; the live-vs-trash
 * switch and the cursor stay with the callers.
 */
function sharedFilterConditions(
  filters: ExportFilters,
): Array<SQL | undefined> {
  return [
    filters.month
      ? and(
          sql`${transactions.date} >= ${filters.month.start}`,
          sql`${transactions.date} < ${filters.month.endExclusive}`,
        )
      : undefined,
    // Inclusive [from, to]; a missing side is a one-sided range. Both legs
    // sit on (user_id, date), so the whole window rides that index.
    filters.dateFrom
      ? sql`${transactions.date} >= ${filters.dateFrom}`
      : undefined,
    filters.dateTo ? sql`${transactions.date} <= ${filters.dateTo}` : undefined,
    filters.cardId ? eq(transactions.cardId, filters.cardId) : undefined,
    filters.paymentMethod === 'unknown'
      ? and(
          isNull(transactions.paymentMethod),
          eq(transactions.kind, 'expense'),
        )
      : filters.paymentMethod === 'card'
        ? eq(transactions.paymentMethod, 'card')
        : filters.paymentMethod === 'cash_bank'
          ? or(
              eq(transactions.paymentMethod, 'cash_bank'),
              and(
                isNull(transactions.paymentMethod),
                ne(transactions.kind, 'expense'),
              ),
            )
          : undefined,
    filters.kind ? eq(transactions.kind, filters.kind) : undefined,
    filters.reportingClassification === 'investment'
      ? isContribution
      : filters.reportingClassification === 'spending'
        ? isSpending
        : undefined,
    filters.categoryIds && filters.categoryIds.length > 0
      ? inArray(transactions.categoryId, filters.categoryIds)
      : undefined,
    // AC12.2/AC12.3: one literal, case-insensitive contains across notes,
    // the category name, the card name and tag names. NULLs (no note, no
    // card) fall out of ILIKE harmlessly; tags need the EXISTS probe.
    filters.q
      ? sql`(
          ${transactions.notes} ILIKE ${likeContains(filters.q)}
          OR ${categories.name} ILIKE ${likeContains(filters.q)}
          ${filters.searchCardNames === false ? sql`` : sql`OR ${paymentCards.name} ILIKE ${likeContains(filters.q)}`}
          OR EXISTS (
            SELECT 1 FROM ${transactionTags}
            JOIN ${tags} ON ${tags.id} = ${transactionTags.tagId}
            WHERE ${transactionTags.transactionId} = ${transactions.id}
              AND ${tags.name} ILIKE ${likeContains(filters.q)}
          )
        )`
      : undefined,
    filters.recurring === true
      ? isNotNull(transactions.recurringRuleId)
      : filters.recurring === false
        ? isNull(transactions.recurringRuleId)
        : undefined,
    // Inclusive paise bounds; bigint column vs bound parameter compares exactly.
    filters.amountMinMinor !== undefined
      ? sql`${transactions.amountMinor} >= ${filters.amountMinMinor}`
      : undefined,
    filters.amountMaxMinor !== undefined
      ? sql`${transactions.amountMinor} <= ${filters.amountMaxMinor}`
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
  ]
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
    ...sharedFilterConditions(filters),
    filters.cursor
      ? cursorCondition(filters.onlyDeleted ?? false, filters.cursor)
      : undefined,
  ]
  return executor
    .select(withCategory)
    .from(transactions)
    .leftJoin(paymentCards, joinCard)
    .leftJoin(categories, joinCategory)
    .where(ownedFilter(transactions, scope, ...conditions))
    .orderBy(
      filters.onlyDeleted
        ? desc(transactions.deletedAt)
        : desc(transactions.date),
      desc(transactions.id),
    )
    .limit(filters.limit)
}

/** One exported row: the transaction, its category snapshot, card and rule name. */
export interface ExportRow extends TransactionWithCategory {
  /** The generating rule's title; null for manual rows (task 8.2, AC13.2). */
  ruleTitle: string | null
}

/**
 * The filter shape of the unpaginated export read: the list's filters minus
 * the pagination-only fields (cursor, limit) and minus the trash switch —
 * the export is always live rows only.
 */
export type ExportFilters = Omit<
  ListFilters,
  'cursor' | 'limit' | 'onlyDeleted'
>

/**
 * The CSV export read (task 8.2): EVERY live row matching the filters — no
 * cursor, no page size — oldest first (date ASC, then id ASC) so the file
 * is deterministic and reads chronologically. The rule title and the card
 * name are joined in SQL through composite (parent_id, user_id) ownership
 * joins, so a generated row can name its rule and a card row its card, and
 * no other user's row can ever match (ADR-0004).
 */
export async function exportRows(
  scope: Scope,
  filters: ExportFilters,
): Promise<ExportRow[]> {
  return db
    .select({
      ...withCategory,
      ruleTitle: recurringRules.title,
    })
    .from(transactions)
    .leftJoin(paymentCards, joinCard)
    .leftJoin(categories, joinCategory)
    .leftJoin(
      recurringRules,
      and(
        eq(recurringRules.id, transactions.recurringRuleId),
        eq(recurringRules.userId, transactions.userId),
      ),
    )
    .where(
      ownedFilter(
        transactions,
        scope,
        isNull(transactions.deletedAt),
        ...sharedFilterConditions(filters),
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.id))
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
    .leftJoin(paymentCards, joinCard)
    .leftJoin(categories, joinCategory)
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

/** Purge-relevant columns of one soft-deleted row (Trash "empty"). */
export interface DeletedForPurge {
  id: string
  /** Generated rows carry the ledger link their purge must clear (ADR-0007). */
  recurringOccurrenceId: string | null
}

/**
 * EVERY soft-deleted transaction in the scope, read INSIDE the caller's
 * write transaction (emptyTrash, AC14.1). Manual rows carry a null link.
 */
export async function listDeletedForPurge(
  scope: Scope,
  tx: TransactionWrite,
): Promise<DeletedForPurge[]> {
  return tx
    .select({
      id: transactions.id,
      recurringOccurrenceId: transactions.recurringOccurrenceId,
    })
    .from(transactions)
    .where(ownedFilter(transactions, scope, isNotNull(transactions.deletedAt)))
    .orderBy(asc(transactions.deletedAt), asc(transactions.id))
}

/**
 * Hard-deletes EVERY soft-deleted transaction in the scope; tag links die
 * via ON DELETE CASCADE, revision rows are never cascaded. Returns the
 * deleted ids so the service's count is what the database actually removed.
 */
export async function deleteAllDeleted(
  scope: Scope,
  tx: TransactionWrite,
): Promise<string[]> {
  const rows = await tx
    .delete(transactions)
    .where(ownedFilter(transactions, scope, isNotNull(transactions.deletedAt)))
    .returning({ id: transactions.id })
  return rows.map((row) => row.id)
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
  id: string = crypto.randomUUID(),
): Promise<void> {
  await tx.insert(entityRevisions).values(ownedValues(scope, { ...values, id }))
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
  existingTx?: TransactionWrite,
): Promise<T> {
  async function locked(tx: TransactionWrite): Promise<T> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`transactions:${scope.userId}`}::text, 0))`,
    )
    return run(tx)
  }
  return existingTx
    ? locked(existingTx)
    : db.transaction(locked, { isolationLevel: 'read committed' })
}

/**
 * The home-page spending summary: every live expense row in [from, today],
 * independent of list filters and pagination. Signed (ADR-0018): a card
 * refund received in the window reduces the total, so it may be negative.
 * Repayments and income are never spending.
 */
export async function spendingTotals(
  scope: Scope,
  from: string,
  today: string,
  currency: string,
) {
  const [totals] = await db
    .select({
      today: sql<number>`coalesce(sum(${spendingMinor}) filter (where ${transactions.date} = ${today}), 0)::bigint`,
      lastSevenDays: sql<number>`coalesce(sum(${spendingMinor}), 0)::bigint`,
    })
    .from(transactions)
    .where(
      ownedFilter(
        transactions,
        scope,
        isNull(transactions.deletedAt),
        eq(transactions.kind, 'expense'),
        eq(transactions.currency, currency),
        sql`${transactions.date} between ${from} and ${today}`,
      ),
    )
  return totals
}
