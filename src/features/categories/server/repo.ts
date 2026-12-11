/**
 * Categories repository — the ONLY file that queries the categories table
 * (Architecture §3). Every statement goes through `ownedFilter` /
 * `ownedValues` (src/db/owned.ts); there is no unscoped query here. Business
 * rules live in service.ts.
 */
import { asc, eq, type ExtractTablesWithRelations } from 'drizzle-orm'
import type {
  NodePgDatabase,
  NodePgQueryResultHKT,
} from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import { categories } from '../../../db/schema'
import type * as schema from '../../../db/schema'

export type CategoryRow = typeof categories.$inferSelect
export type NewCategory = Omit<typeof categories.$inferInsert, 'userId'>

/** Anything that can run a query: the pool db or an open transaction. */
export type DbExecutor =
  | NodePgDatabase<typeof schema>
  | PgTransaction<
      NodePgQueryResultHKT,
      typeof schema,
      ExtractTablesWithRelations<typeof schema>
    >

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
): Promise<CategoryRow[]> {
  return db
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

/** Inserts one row with `user_id` injected; fails on a real conflict. */
export async function insert(
  scope: Scope,
  values: NewCategory,
  tx?: DbExecutor,
): Promise<CategoryRow> {
  const executor = tx ?? db
  const rows = await executor
    .insert(categories)
    .values(ownedValues(scope, values))
    .returning()
  if (!rows[0]) throw new Error('categories insert returned no row')
  return rows[0]
}

export interface InsertManyOptions {
  /** `ON CONFLICT DO NOTHING` — used by the per-user seed, which must never fail sign-up. */
  onConflictDoNothing?: boolean
}

/** Runs the callback inside one database transaction (the pool db owns it). */
export function inTransaction<T>(
  run: (tx: DbExecutor) => Promise<T>,
): Promise<T> {
  return db.transaction(run)
}

/** Inserts several rows in one statement (the 18-row seed). */
export async function insertMany(
  scope: Scope,
  values: NewCategory[],
  tx?: DbExecutor,
  options: InsertManyOptions = {},
): Promise<CategoryRow[]> {
  const executor = tx ?? db
  const statement = executor
    .insert(categories)
    .values(values.map((value) => ownedValues(scope, value)))
  return (
    options.onConflictDoNothing ? statement.onConflictDoNothing() : statement
  ).returning()
}
