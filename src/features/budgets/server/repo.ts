/**
 * Budgets repository — the ONLY file that queries the budgets table
 * (Architecture §3). Every statement goes through `ownedFilter` /
 * `ownedValues` (src/db/owned.ts); there is no unscoped query here.
 * Business rules live in service.ts.
 *
 * The month selection is the as-of join Architecture §8 describes: for the
 * viewed month, the row with the GREATEST effective_from ≤ the month's
 * first day, per category (`DISTINCT ON`), never archived. Spent totals
 * are aggregated in SQL per (category, currency) and cast ::bigint.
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
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  budgets,
  categories,
  entityRevisions,
  transactions,
  users,
} from '../../../db/schema'
import { isSpending, signedExpenseMinor } from '../../../db/reporting'
import type * as schema from '../../../db/schema'

export type BudgetRow = typeof budgets.$inferSelect
export type NewBudget = Omit<typeof budgets.$inferInsert, 'userId'>
export type RevisionRow = typeof entityRevisions.$inferSelect
export type NewRevision = Omit<typeof entityRevisions.$inferInsert, 'userId'>

export type BudgetWrite = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>

/** The composite ownership join (category_id, user_id) — ADR-0004. */
const joinCategory = and(
  eq(categories.id, budgets.categoryId),
  eq(categories.userId, budgets.userId),
)

/** Category display snapshot carried on every read (the page renders it). */
const categorySnapshot = {
  categoryName: categories.name,
  categoryColor: categories.color,
  categoryIcon: categories.icon,
}

/** Settings for validating the effective month and consumption category. */
export async function getBudgetSettings(scope: Scope) {
  const [row] = await db
    .select({
      timeZone: users.timeZone,
      investmentReporting: users.investmentReporting,
    })
    .from(users)
    // The scope IS the user row: users has no user_id column for owned().
    .where(eq(users.id, scope.userId))
    .limit(1)
  return row
}

export interface EffectiveBudgetRow extends BudgetRow {
  categoryName: string
  categoryColor: string
  categoryIcon: string
  /** The category's fixed/variable flag (AC2.7): a fixed commitment paid
   * exactly to its limit reads "Paid in full" (AC8.4). */
  categoryIsFixed: boolean
}

/**
 * The budgets in force at `monthStart`: per category, the row with the
 * greatest effective_from ≤ monthStart that is not archived, in a category
 * that is neither archived nor income (AC8.6 — archived categories' budgets
 * are hidden and not counted; budgets only ever target expense categories).
 */
export async function listEffectiveForMonth(
  scope: Scope,
  monthStart: string,
): Promise<EffectiveBudgetRow[]> {
  return (
    db
      .selectDistinctOn([budgets.categoryId], {
        id: budgets.id,
        userId: budgets.userId,
        categoryId: budgets.categoryId,
        amountMinor: budgets.amountMinor,
        currency: budgets.currency,
        // BUD-01 period columns (task 4.2): carried on every read.
        periodKind: budgets.periodKind,
        openingCarryMinor: budgets.openingCarryMinor,
        carryCapMinor: budgets.carryCapMinor,
        effectiveFrom: budgets.effectiveFrom,
        archivedAt: budgets.archivedAt,
        createdAt: budgets.createdAt,
        updatedAt: budgets.updatedAt,
        ...categorySnapshot,
        categoryIsFixed: categories.isFixed,
      })
      .from(budgets)
      .innerJoin(categories, joinCategory)
      .where(
        ownedFilter(
          budgets,
          scope,
          isNull(budgets.archivedAt),
          sql`${budgets.effectiveFrom} <= ${monthStart}`,
          eq(categories.isArchived, false),
          eq(categories.kind, 'expense'),
        ),
      )
      // DISTINCT ON requires the ordering to lead with its expressions; the
      // greatest effective_from per category wins the dedupe.
      .orderBy(asc(budgets.categoryId), desc(budgets.effectiveFrom))
  )
}

export interface SpentRow {
  categoryId: string
  categoryName: string
  categoryColor: string
  categoryIcon: string
  currency: string
  total: number
}

/**
 * Expense spend per (category, currency) inside the half-open month range.
 * Soft-deleted rows are excluded (ADR-0015); recurring-generated rows are
 * ordinary rows and included; the category join filters out archived
 * categories (AC8.6) via the composite ownership keys.
 */
export async function listSpentByCategory(
  scope: Scope,
  range: { start: string; endExclusive: string },
): Promise<SpentRow[]> {
  return db
    .select({
      categoryId: categories.id,
      ...categorySnapshot,
      currency: transactions.currency,
      total: sql<number>`sum(${signedExpenseMinor})::bigint`,
    })
    .from(transactions)
    .innerJoin(
      categories,
      and(
        eq(categories.id, transactions.categoryId),
        eq(categories.userId, transactions.userId),
      ),
    )
    .where(
      ownedFilter(
        transactions,
        scope,
        isNull(transactions.deletedAt),
        isSpending,
        eq(categories.isArchived, false),
        gte(transactions.date, range.start),
        lt(transactions.date, range.endExclusive),
      ),
    )
    .groupBy(
      categories.id,
      categories.name,
      categories.color,
      categories.icon,
      transactions.currency,
    )
}

/** One category's row for an exact month start — archived rows INCLUDED
 * (setBudget must find and restore a removed budget, AC8.1 re-set). */
export async function findByCategoryAndMonth(
  scope: Scope,
  categoryId: string,
  effectiveFrom: string,
  tx: BudgetWrite,
): Promise<BudgetRow | undefined> {
  const [row] = await tx
    .select()
    .from(budgets)
    .where(
      ownedFilter(
        budgets,
        scope,
        eq(budgets.categoryId, categoryId),
        eq(budgets.effectiveFrom, effectiveFrom),
      ),
    )
    .for('update')
  return row
}

/**
 * The LIVE row governing one category at `monthStart` (BUD-01, plan §Read
 * path): the greatest effective_from ≤ monthStart that is not archived —
 * the same as-of rule listEffectiveForMonth applies, for a single category.
 * Answers "which row governs month M" (field inheritance) and "is this a
 * run start" (the month-before check for an opening carry).
 */
export async function findGoverningRow(
  scope: Scope,
  categoryId: string,
  monthStart: string,
  tx: BudgetWrite,
): Promise<BudgetRow | undefined> {
  const [row] = await tx
    .select()
    .from(budgets)
    .where(
      ownedFilter(
        budgets,
        scope,
        eq(budgets.categoryId, categoryId),
        isNull(budgets.archivedAt),
        sql`${budgets.effectiveFrom} <= ${monthStart}`,
      ),
    )
    // The greatest effective_from ≤ monthStart wins.
    .orderBy(desc(budgets.effectiveFrom))
    .limit(1)
  return row
}

/**
 * Non-archived budget rows of the given categories with effective_from ≤
 * monthStart (BUD-01, plan §Read path): the row history the pure period
 * fold walks. All columns including the period fields; ordered for a
 * stable fold input (category, then month). The existing unique index on
 * (user_id, category_id, effective_from) serves the as-of filter.
 */
export async function listHistoryForCategories(
  scope: Scope,
  categoryIds: string[],
  monthStart: string,
): Promise<BudgetRow[]> {
  if (categoryIds.length === 0) return []
  return db
    .select()
    .from(budgets)
    .where(
      ownedFilter(
        budgets,
        scope,
        inArray(budgets.categoryId, categoryIds),
        isNull(budgets.archivedAt),
        sql`${budgets.effectiveFrom} <= ${monthStart}`,
      ),
    )
    .orderBy(asc(budgets.categoryId), asc(budgets.effectiveFrom))
}

/** One (category, MONTH, currency) expense total (BUD-01, plan §Read path). */
export interface SpendByCategoryMonthRow {
  categoryId: string
  /** `YYYY-MM`, derived in SQL from the transaction date. */
  month: string
  currency: string
  total: number
}

/**
 * Signed expense spend grouped by (category, month, currency) inside the
 * half-open range — the per-month series the period fold consumes. The
 * same isSpending/soft-delete/archived-category filters as
 * listSpentByCategory; the month is derived with the insights read model's
 * to_char(::timestamp) pattern (local midnight — no zone in play).
 */
export async function listSpentByCategoryMonth(
  scope: Scope,
  range: { start: string; endExclusive: string },
): Promise<SpendByCategoryMonthRow[]> {
  const monthExpr = sql<string>`to_char(${transactions.date}::timestamp, 'YYYY-MM')`
  return db
    .select({
      categoryId: categories.id,
      month: monthExpr,
      currency: transactions.currency,
      total: sql<number>`sum(${signedExpenseMinor})::bigint`,
    })
    .from(transactions)
    .innerJoin(
      categories,
      and(
        eq(categories.id, transactions.categoryId),
        eq(categories.userId, transactions.userId),
      ),
    )
    .where(
      ownedFilter(
        transactions,
        scope,
        isNull(transactions.deletedAt),
        isSpending,
        eq(categories.isArchived, false),
        gte(transactions.date, range.start),
        lt(transactions.date, range.endExclusive),
      ),
    )
    .groupBy(
      categories.id,
      transactions.currency,
      sql`to_char(${transactions.date}::timestamp, 'YYYY-MM')`,
    )
}

export async function insert(
  scope: Scope,
  values: NewBudget,
  tx: BudgetWrite,
): Promise<BudgetRow> {
  const rows = await tx
    .insert(budgets)
    .values(ownedValues(scope, values))
    .returning()
  if (!rows[0]) throw new Error('budgets insert returned no row')
  return rows[0]
}

export async function updateById(
  scope: Scope,
  id: string,
  // BUD-01: the period columns join the change set (task 4.4 — an update
  // persists periodKind/openingCarryMinor/carryCapMinor with the amount).
  changes: Partial<
    Pick<
      NewBudget,
      | 'amountMinor'
      | 'currency'
      | 'archivedAt'
      | 'periodKind'
      | 'openingCarryMinor'
      | 'carryCapMinor'
    >
  > &
    Pick<NewBudget, 'updatedAt'>,
  tx: BudgetWrite,
): Promise<BudgetRow | undefined> {
  const [row] = await tx
    .update(budgets)
    .set(changes)
    .where(ownedFilter(budgets, scope, eq(budgets.id, id)))
    .returning()
  return row
}

/**
 * Soft-removes (AC8.1) every live row of the category and returns them (the
 * service writes one delete revision per row). Rows already archived are
 * left untouched so a revision is never written twice for one removal.
 */
export async function archiveAllByCategory(
  scope: Scope,
  categoryId: string,
  now: Date,
  tx: BudgetWrite,
): Promise<BudgetRow[]> {
  return tx
    .update(budgets)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      ownedFilter(
        budgets,
        scope,
        eq(budgets.categoryId, categoryId),
        isNull(budgets.archivedAt),
      ),
    )
    .returning()
}

export async function writeRevision(
  scope: Scope,
  values: Omit<NewRevision, 'userId' | 'id'>,
  tx: BudgetWrite,
): Promise<void> {
  await tx
    .insert(entityRevisions)
    .values(ownedValues(scope, { id: crypto.randomUUID(), ...values }))
}

/* ------------------------------------------------------------------ *
 * Edit history and Trash (task 8.5, AC14.1/AC14.2). Same ownership
 * discipline as above; the service caps and shapes the results.
 * ------------------------------------------------------------------ */

/** One budget row's revision history, newest first (ADR-0015), capped. */
export async function listBudgetRevisions(
  scope: Scope,
  entityType: string,
  budgetId: string,
  limit: number,
): Promise<RevisionRow[]> {
  return db
    .select()
    .from(entityRevisions)
    .where(
      ownedFilter(
        entityRevisions,
        scope,
        eq(entityRevisions.entityType, entityType),
        eq(entityRevisions.entityId, budgetId),
      ),
    )
    .orderBy(desc(entityRevisions.createdAt), desc(entityRevisions.id))
    .limit(limit)
}

/** Row lock held to the end of the write transaction (restore/purge). */
export async function lockBudgetById(
  scope: Scope,
  id: string,
  tx: BudgetWrite,
): Promise<BudgetRow | undefined> {
  const [row] = await tx
    .select()
    .from(budgets)
    .where(ownedFilter(budgets, scope, eq(budgets.id, id)))
    .for('update')
  return row
}

/** Hard delete of a trashed (archived) budget row; guarded by the service. */
export async function deleteBudgetById(
  scope: Scope,
  id: string,
  tx: BudgetWrite,
): Promise<boolean> {
  const [row] = await tx
    .delete(budgets)
    .where(ownedFilter(budgets, scope, eq(budgets.id, id)))
    .returning({ id: budgets.id })
  return row !== undefined
}

/** An archived budget row plus its category's name and archived flag. */
export interface ArchivedBudgetWithCategory extends BudgetRow {
  categoryName: string
  /** canRestore is false while the category itself is archived (AC8.6). */
  categoryIsArchived: boolean
}

/** Trashed budgets (archived_at set), newest removal first (AC14.1). */
export async function listArchivedWithCategory(
  scope: Scope,
  limit: number,
): Promise<ArchivedBudgetWithCategory[]> {
  return db
    .select({
      id: budgets.id,
      userId: budgets.userId,
      categoryId: budgets.categoryId,
      amountMinor: budgets.amountMinor,
      currency: budgets.currency,
      // BUD-01 period columns (task 4.2): carried so the row stays a full
      // BudgetRow (Trash restore must keep them, plan §Service rules).
      periodKind: budgets.periodKind,
      openingCarryMinor: budgets.openingCarryMinor,
      carryCapMinor: budgets.carryCapMinor,
      effectiveFrom: budgets.effectiveFrom,
      archivedAt: budgets.archivedAt,
      createdAt: budgets.createdAt,
      updatedAt: budgets.updatedAt,
      categoryName: categories.name,
      categoryIsArchived: categories.isArchived,
    })
    .from(budgets)
    .innerJoin(categories, joinCategory)
    .where(ownedFilter(budgets, scope, isNotNull(budgets.archivedAt)))
    .orderBy(desc(budgets.archivedAt), asc(budgets.id))
    .limit(limit)
}

/**
 * Serialize budget writes per user, even when that user has no rows to
 * lock (same shape as the other features' write transactions).
 */
export function inWriteTransaction<T>(
  scope: Scope,
  run: (tx: BudgetWrite) => Promise<T>,
): Promise<T> {
  return db.transaction(
    async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`budgets:${scope.userId}`}::text, 0))`,
      )
      return run(tx)
    },
    { isolationLevel: 'read committed' },
  )
}
