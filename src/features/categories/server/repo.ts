/**
 * Categories repository — the ONLY file that queries the categories table
 * (Architecture §3). Every statement goes through `ownedFilter` /
 * `ownedValues` (src/db/owned.ts); there is no unscoped query here. Business
 * rules live in service.ts.
 */
import {
  asc,
  eq,
  isNull,
  sql,
  type ExtractTablesWithRelations,
} from 'drizzle-orm'
import type {
  NodePgDatabase,
  NodePgQueryResultHKT,
} from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  budgets,
  categories,
  entityRevisions,
  transactions,
} from '../../../db/schema'
import type * as schema from '../../../db/schema'

export type CategoryRow = typeof categories.$inferSelect
export type NewCategory = Omit<typeof categories.$inferInsert, 'userId'>
type CategoryChanges = Partial<
  Pick<
    NewCategory,
    'name' | 'icon' | 'color' | 'isFixed' | 'isInvestment' | 'isArchived'
  >
> &
  Pick<NewCategory, 'updatedAt'>

export type CategoryTransaction = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>
type DbExecutor = NodePgDatabase<typeof schema> | CategoryTransaction

export interface ListFilters {
  kind?: (typeof schema.categoryKindEnum.enumValues)[number]
  includeArchived?: boolean
}

/**
 * All of the user's categories, stable order: kind (expense before income),
 * then display order, then name — sorted in SQL, never in JavaScript.
 */
export async function listByUser(
  scope: Scope,
  filters: ListFilters = {},
  executor: DbExecutor = db,
): Promise<CategoryRow[]> {
  return executor
    .select()
    .from(categories)
    .where(
      ownedFilter(
        categories,
        scope,
        filters.kind ? eq(categories.kind, filters.kind) : undefined,
        filters.includeArchived ? undefined : eq(categories.isArchived, false),
      ),
    )
    .orderBy(
      asc(categories.kind),
      asc(categories.sortOrder),
      asc(categories.name),
      asc(categories.id),
    )
}

/** The user's category by id, or undefined when missing or owned by someone else. */
export async function findById(
  scope: Scope,
  id: string,
): Promise<CategoryRow | undefined> {
  const rows = await db
    .select()
    .from(categories)
    .where(ownedFilter(categories, scope, eq(categories.id, id)))
    .limit(1)
  return rows[0]
}

export async function lockById(
  scope: Scope,
  id: string,
  tx: CategoryTransaction,
): Promise<CategoryRow | undefined> {
  const [row] = await tx
    .select()
    .from(categories)
    .where(ownedFilter(categories, scope, eq(categories.id, id)))
    .for('update')
  return row
}

/** Inserts one row with `user_id` injected; fails on a real conflict. */
export async function insert(
  scope: Scope,
  values: NewCategory,
  tx: CategoryTransaction,
): Promise<CategoryRow> {
  const rows = await tx
    .insert(categories)
    .values(ownedValues(scope, values))
    .returning()
  if (!rows[0]) throw new Error('categories insert returned no row')
  return rows[0]
}

export async function updateById(
  scope: Scope,
  id: string,
  changes: CategoryChanges,
  tx: CategoryTransaction,
): Promise<CategoryRow | undefined> {
  const [row] = await tx
    .update(categories)
    .set(changes)
    .where(ownedFilter(categories, scope, eq(categories.id, id)))
    .returning()
  return row
}

/**
 * Counts the rows that physically reference the category. Transactions
 * (including trash) and budgets (Phase 6) are counted HERE; recurring rules
 * are counted cross-feature through the recurring service's
 * countRulesForCategory (Architecture §3: other features through their
 * service, never their repo) and merged in the service layer.
 *
 * Budget counts mirror the recurring-rules semantics (AC2.4/AC2.5):
 * - `budgets` counts EVERY row (removed rows included) — the DELETE guard:
 *   the composite foreign key is ON DELETE RESTRICT, so even an archived
 *   budget row physically blocks the delete, and counting everything gives
 *   the friendly conflict with its counts first.
 * - `activeBudgets` counts rows that still apply (archived_at IS NULL) —
 *   the ARCHIVE guard: a removed budget no longer blocks archiving, a live
 *   one does, exactly like an active (non-trashed) rule. A live row always
 *   governs at least its own effective month, so no effective_from filter
 *   is needed.
 */
export async function countReferences(
  scope: Scope,
  id: string,
  tx: CategoryTransaction,
): Promise<{
  transactions: number
  budgets: number
  activeBudgets: number
}> {
  const [transactionsRow, budgetsRow, activeBudgetsRow] = await Promise.all([
    tx
      .select({ count: sql<number>`count(*)::integer` })
      .from(transactions)
      .where(ownedFilter(transactions, scope, eq(transactions.categoryId, id))),
    tx
      .select({ count: sql<number>`count(*)::integer` })
      .from(budgets)
      .where(ownedFilter(budgets, scope, eq(budgets.categoryId, id))),
    tx
      .select({ count: sql<number>`count(*)::integer` })
      .from(budgets)
      .where(
        ownedFilter(
          budgets,
          scope,
          eq(budgets.categoryId, id),
          isNull(budgets.archivedAt),
        ),
      ),
  ])
  return {
    transactions: transactionsRow[0]?.count ?? 0,
    budgets: budgetsRow[0]?.count ?? 0,
    activeBudgets: activeBudgetsRow[0]?.count ?? 0,
  }
}

/**
 * AC2.5: point every transaction of `fromCategoryId` (trash included) at
 * `toCategoryId` and return the number moved. The caller has already proven
 * both categories are owned, of the same kind, and that the target is
 * visible; the composite foreign key makes a cross-user move impossible.
 *
 * ADR-0015: a reassignment is an update of every moved row, so one revision
 * per row is written HERE in the same transaction, mirroring the
 * transactions feature's field-diff shape (entityType 'transaction', per
 * TRANSACTION_ENTITY there — imported cross-feature would break the repo
 * layering). The moved row's history therefore explains the category change.
 */
export async function reassignTransactions(
  scope: Scope,
  fromCategoryId: string,
  toCategoryId: string,
  now: Date,
  tx: CategoryTransaction,
): Promise<number> {
  const rows = await tx
    .update(transactions)
    .set({ categoryId: toCategoryId, updatedAt: now })
    .where(
      ownedFilter(
        transactions,
        scope,
        eq(transactions.categoryId, fromCategoryId),
      ),
    )
    .returning({ id: transactions.id })
  if (rows.length > 0) {
    await tx.insert(entityRevisions).values(
      rows.map((row) =>
        ownedValues(scope, {
          id: crypto.randomUUID(),
          entityType: 'transaction',
          entityId: row.id,
          action: 'update' as const,
          diff: {
            categoryId: { before: fromCategoryId, after: toCategoryId },
          },
          createdAt: now,
        }),
      ),
    )
  }
  return rows.length
}

export async function deleteById(
  scope: Scope,
  id: string,
  tx: CategoryTransaction,
): Promise<boolean> {
  const [row] = await tx
    .delete(categories)
    .where(ownedFilter(categories, scope, eq(categories.id, id)))
    .returning({ id: categories.id })
  return row !== undefined
}

export async function persistOrder(
  scope: Scope,
  kind: NonNullable<ListFilters['kind']>,
  ids: string[],
  now: Date,
  tx: CategoryTransaction,
): Promise<void> {
  // Pass a single array parameter; ordinality provides one-based positions.
  const position = sql`desired.position::integer`
  await tx
    .update(categories)
    .set({ sortOrder: position, updatedAt: now })
    .from(
      sql`unnest(${sql.param(ids)}::text[]) with ordinality as desired(id, position)`,
    )
    .where(
      ownedFilter(
        categories,
        scope,
        eq(categories.kind, kind),
        sql`${categories.id} = desired.id`,
        sql`${categories.sortOrder} <> ${position}`,
      ),
    )
}

export interface InsertManyOptions {
  /** `ON CONFLICT DO NOTHING` — used by the per-user seed, which must never fail sign-up. */
  onConflictDoNothing?: boolean
}

/**
 * Serialize category writes per user, even when that user has no rows to
 * lock. Hold the lock through commit; a waiting reorder reads a fresh
 * snapshot after taking it. The advisory statement accesses no table.
 */
export function inWriteTransaction<T>(
  scope: Scope,
  run: (tx: CategoryTransaction) => Promise<T>,
  tx?: CategoryTransaction,
): Promise<T> {
  async function locked(executor: CategoryTransaction): Promise<T> {
    await executor.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`categories:${scope.userId}`}::text, 0))`,
    )
    return run(executor)
  }

  return tx
    ? locked(tx)
    : db.transaction(locked, { isolationLevel: 'read committed' })
}

/** Inserts several rows in one statement (the 18-row seed). */
export async function insertMany(
  scope: Scope,
  values: NewCategory[],
  tx: CategoryTransaction,
  options: InsertManyOptions = {},
): Promise<CategoryRow[]> {
  const statement = tx
    .insert(categories)
    .values(values.map((value) => ownedValues(scope, value)))
  return (
    options.onConflictDoNothing ? statement.onConflictDoNothing() : statement
  ).returning()
}
