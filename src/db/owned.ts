/**
 * Ownership helpers (ADR-0004 / ADR-0009 appendix) — the ONLY way application
 * code touches a user-owned table.
 *
 * Chosen shape (minimal and composable, per the task contract):
 * - `ownedFilter(table, scope, ...conditions)` builds the WHERE clause for
 *   `select` / `update` / `delete`: `user_id = scope.userId` ANDed with any
 *   additional conditions (undefined entries are ignored by `and()`).
 * - `ownedValues(scope, values)` injects `user_id` into the values object for
 *   `insert`.
 *
 * There is deliberately no unscoped escape hatch: a repository cannot build a
 * statement on an owned table without passing a Scope. Composite foreign keys
 * `(parent_id, user_id)` (ADR-0004) make cross-user parent references
 * impossible at the database level, so an owned() join through a child table
 * can only reach the user's own parents.
 *
 * `Scope` is constructed only in sessionMiddleware and requireSession
 * (src/server/server-fn.ts) — never from client input.
 */
import { and, eq, type SQL } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'

export interface Scope {
  readonly userId: string
}

/** Any Drizzle table that carries the ownership column `user_id`. */
export type OwnedTable = { userId: PgColumn }

/**
 * WHERE clause for select / update / delete: ownership ANDed with the given
 * conditions. The result is always a truthy SQL condition (ownership is
 * never omitted), so callers cannot accidentally build an unfiltered
 * statement through this helper.
 */
export function ownedFilter(
  table: OwnedTable,
  scope: Scope,
  ...conditions: Array<SQL | undefined>
): SQL | undefined {
  return and(eq(table.userId, scope.userId), ...conditions)
}

/** Insert values with `user_id` injected from the scope. */
export function ownedValues<TValues extends Record<string, unknown>>(
  scope: Scope,
  values: TValues,
): TValues & { userId: string } {
  return { ...values, userId: scope.userId }
}
