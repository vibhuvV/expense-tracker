/**
 * Net worth repository — the ONLY file that queries the net-worth tables
 * (Architecture §3). Every statement is scoped: `ownedFilter` / `ownedValues`
 * (src/db/owned.ts) for the query builder, and the explicit
 * `user_id = scope.userId` predicate inside the one raw generate_series
 * statement (Architecture §8's mandated shape — drizzle-kit has no lateral/
 * set-returning builder; the join to accounts re-checks the composite
 * (id, user_id) pair, so a cross-user row cannot leak).
 *
 * Read models (Architecture §8):
 * - CURRENT balances = the latest snapshot per account with
 *   as_of_date ≤ today — `SELECT DISTINCT ON (account_id) … ORDER BY
 *   account_id, as_of_date DESC`, LEFT JOINed so snapshot-less accounts
 *   still list (null balance).
 * - SERIES = a generate_series month axis joined to each account's latest
 *   snapshot on or before the month end, clamped at today; per-(currency,
 *   type) sums in SQL, cast ::bigint (ADR-0005, INT8 parser throws > 2^53).
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from 'drizzle-orm'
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
  netWorthAccounts,
  netWorthSnapshots,
  users,
} from '../../../db/schema'
import type * as schema from '../../../db/schema'

export type AccountRow = typeof netWorthAccounts.$inferSelect
export type SnapshotRow = typeof netWorthSnapshots.$inferSelect
export type NewAccount = Omit<typeof netWorthAccounts.$inferInsert, 'userId'>
export type NewSnapshot = Omit<typeof netWorthSnapshots.$inferInsert, 'userId'>
export type RevisionRow = typeof entityRevisions.$inferSelect
export type NewRevision = Omit<typeof entityRevisions.$inferInsert, 'userId'>

export type NetWorthWrite = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>

type DbExecutor = NodePgDatabase<typeof schema> | NetWorthWrite

/** The user's time zone — reads are as-of "today" there (ADR-0006). */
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

/**
 * The per-account latest snapshot ≤ `asOfDate`, as a DISTINCT ON subquery
 * (Architecture §8's exact shape). Uncorrelated (user-scoped only), so both
 * readers below can reuse one builder.
 */
function latestSnapshots(scope: Scope, asOfDate: string) {
  return (
    db
      .selectDistinctOn([netWorthSnapshots.accountId], {
        accountId: netWorthSnapshots.accountId,
        balanceMinor: netWorthSnapshots.balanceMinor,
        asOfDate: netWorthSnapshots.asOfDate,
      })
      .from(netWorthSnapshots)
      .where(
        ownedFilter(
          netWorthSnapshots,
          scope,
          lte(netWorthSnapshots.asOfDate, asOfDate),
        ),
      )
      // DISTINCT ON requires the ordering to lead with its expressions; the
      // greatest as_of_date per account wins the dedupe.
      .orderBy(
        asc(netWorthSnapshots.accountId),
        desc(netWorthSnapshots.asOfDate),
      )
      .as('latest')
  )
}

export interface AccountWithBalanceRow extends AccountRow {
  currentBalanceMinor: number | null
  lastSnapshotDate: string | null
}

/**
 * Every account (archived INCLUDED — the page flags them; the service
 * excludes archived from totals) with its current balance. LEFT JOIN: a
 * never-snapshotted account lists with a null balance (AC10.6 explainer).
 */
export async function listAccountsWithBalance(
  scope: Scope,
  asOfDate: string,
): Promise<AccountWithBalanceRow[]> {
  const latest = latestSnapshots(scope, asOfDate)
  const rows = await db
    .select({
      id: netWorthAccounts.id,
      userId: netWorthAccounts.userId,
      name: netWorthAccounts.name,
      type: netWorthAccounts.type,
      kind: netWorthAccounts.kind,
      currency: netWorthAccounts.currency,
      sortOrder: netWorthAccounts.sortOrder,
      notes: netWorthAccounts.notes,
      archivedAt: netWorthAccounts.archivedAt,
      createdAt: netWorthAccounts.createdAt,
      updatedAt: netWorthAccounts.updatedAt,
      currentBalanceMinor: latest.balanceMinor,
      lastSnapshotDate: latest.asOfDate,
    })
    .from(netWorthAccounts)
    .leftJoin(latest, eq(latest.accountId, netWorthAccounts.id))
    .where(ownedFilter(netWorthAccounts, scope))
    .orderBy(
      asc(netWorthAccounts.sortOrder),
      asc(netWorthAccounts.createdAt),
      asc(netWorthAccounts.id),
    )
  // A LEFT JOIN null arrives as null through the subquery field; make the
  // optionality explicit for the service DTO mapping.
  return rows.map((row) => ({
    ...row,
    currentBalanceMinor: row.currentBalanceMinor ?? null,
    lastSnapshotDate: row.lastSnapshotDate ?? null,
  }))
}

export interface CurrentTotalsRow {
  currency: string
  type: 'asset' | 'liability'
  total: number
}

/**
 * Live accounts' per-(currency, type) signed balance sums (AC10.3): the
 * DISTINCT ON latest snapshot per account, aggregated in SQL, ::bigint cast.
 * Archived accounts are excluded HERE (current view only — history keeps
 * them). A currency survives only while it has a live account.
 */
export async function listCurrentTotals(
  scope: Scope,
  asOfDate: string,
): Promise<CurrentTotalsRow[]> {
  const latest = latestSnapshots(scope, asOfDate)
  return db
    .select({
      currency: netWorthAccounts.currency,
      type: netWorthAccounts.type,
      total: sql<number>`coalesce(sum(${latest.balanceMinor}), 0)::bigint`,
    })
    .from(netWorthAccounts)
    .leftJoin(latest, eq(latest.accountId, netWorthAccounts.id))
    .where(
      ownedFilter(netWorthAccounts, scope, isNull(netWorthAccounts.archivedAt)),
    )
    .groupBy(netWorthAccounts.currency, netWorthAccounts.type)
}

export interface SeriesAggregateRow {
  month: string
  currency: string
  type: 'asset' | 'liability'
  total: number
}

/**
 * The monthly as-of series (AC10.4, Architecture §8's net-worth paragraph).
 * One statement: a generate_series month-start axis, joined to every
 * snapshot dated on or before that month's END (clamped at `today`, so the
 * current month is "as of now" and future-dated snapshots never appear
 * early), the latest per (month, account) picked by DISTINCT ON, then the
 * per-(month, currency, type) SQL sum. Months before an account's first
 * snapshot produce no rows for it; the month label uses the established
 * to_char(::timestamp) pattern (timezone-proof — no zone in play).
 */
export async function listMonthlySeries(
  scope: Scope,
  axis: { start: string; end: string; today: string },
): Promise<SeriesAggregateRow[]> {
  const result = await db.execute<{
    month: string
    currency: string
    type: 'asset' | 'liability'
    total: number
  }>(sql`
    with axis as (
      select generate_series(
        ${axis.start}::date,
        ${axis.end}::date,
        interval '1 month'
      )::date as month_start
    ),
    valued as (
      select
        to_char(axis.month_start::timestamp, 'YYYY-MM') as month,
        s.account_id,
        s.balance_minor,
        s.currency,
        s.as_of_date,
        a.type
      from axis
      join net_worth_snapshots s
        on s.user_id = ${scope.userId}
       and s.as_of_date <= least(
             (axis.month_start + interval '1 month' - interval '1 day')::date,
             ${axis.today}::date)
      -- The composite ownership join: an account row can only match its
      -- own user's snapshots, so the type/currency join adds no leak path.
      join net_worth_accounts a
        on a.id = s.account_id and a.user_id = s.user_id
    ),
    picked as (
      select distinct on (month, account_id)
        month, currency, balance_minor, type
      from valued
      order by month, account_id, as_of_date desc
    )
    select month, currency, type, sum(balance_minor)::bigint as total
    from picked
    group by month, currency, type
    order by month asc, currency asc, type asc
  `)
  // The INT8 parser returns numbers and throws above 2^53 (ADR-0005);
  // assert the shape so a driver change fails loudly instead of stringing.
  return result.rows.map((row) => ({
    month: row.month,
    currency: row.currency,
    type: row.type,
    total:
      typeof row.total === 'number'
        ? row.total
        : (() => {
            const parsed = Number(row.total)
            if (!Number.isSafeInteger(parsed)) {
              throw new Error(
                `series total outside the safe range: ${String(row.total)}`,
              )
            }
            return parsed
          })(),
  }))
}

export interface SnapshotWithAccountRow extends SnapshotRow {
  accountName: string
}

/** Recent snapshots for the history table, newest first. The account name
 * rides along through the composite ownership join (ADR-0004). */
export async function listSnapshots(
  scope: Scope,
  limit: number,
): Promise<SnapshotWithAccountRow[]> {
  return db
    .select({
      id: netWorthSnapshots.id,
      userId: netWorthSnapshots.userId,
      accountId: netWorthSnapshots.accountId,
      asOfDate: netWorthSnapshots.asOfDate,
      balanceMinor: netWorthSnapshots.balanceMinor,
      currency: netWorthSnapshots.currency,
      createdAt: netWorthSnapshots.createdAt,
      updatedAt: netWorthSnapshots.updatedAt,
      accountName: netWorthAccounts.name,
    })
    .from(netWorthSnapshots)
    .innerJoin(
      netWorthAccounts,
      and(
        eq(netWorthAccounts.id, netWorthSnapshots.accountId),
        eq(netWorthAccounts.userId, netWorthSnapshots.userId),
      ),
    )
    .where(ownedFilter(netWorthSnapshots, scope))
    .orderBy(
      desc(netWorthSnapshots.asOfDate),
      desc(netWorthSnapshots.createdAt),
      asc(netWorthAccounts.name),
      asc(netWorthSnapshots.id),
    )
    .limit(limit)
}

// ---------------------------------------------------------------------------
// Account writes (transactional — the service supplies the tx)
// ---------------------------------------------------------------------------

export async function lockAccountById(
  scope: Scope,
  id: string,
  tx: NetWorthWrite,
): Promise<AccountRow | undefined> {
  const [row] = await tx
    .select()
    .from(netWorthAccounts)
    .where(ownedFilter(netWorthAccounts, scope, eq(netWorthAccounts.id, id)))
    .for('update')
  return row
}

export async function insertAccount(
  scope: Scope,
  values: NewAccount,
  tx: NetWorthWrite,
): Promise<AccountRow> {
  const rows = await tx
    .insert(netWorthAccounts)
    .values(ownedValues(scope, values))
    .returning()
  if (!rows[0]) throw new Error('net_worth_accounts insert returned no row')
  return rows[0]
}

export async function updateAccountById(
  scope: Scope,
  id: string,
  changes: Partial<
    Pick<NewAccount, 'name' | 'type' | 'kind' | 'notes' | 'updatedAt'>
  >,
  tx: NetWorthWrite,
): Promise<AccountRow | undefined> {
  const [row] = await tx
    .update(netWorthAccounts)
    .set(changes)
    .where(ownedFilter(netWorthAccounts, scope, eq(netWorthAccounts.id, id)))
    .returning()
  return row
}

export async function archiveAccountById(
  scope: Scope,
  id: string,
  now: Date,
  tx: NetWorthWrite,
): Promise<AccountRow | undefined> {
  const [row] = await tx
    .update(netWorthAccounts)
    .set({ archivedAt: now, updatedAt: now })
    .where(
      ownedFilter(
        netWorthAccounts,
        scope,
        eq(netWorthAccounts.id, id),
        isNull(netWorthAccounts.archivedAt),
      ),
    )
    .returning()
  return row
}

/** The next display position: after every existing account of the user. */
export async function nextSortOrder(
  scope: Scope,
  executor: DbExecutor = db,
): Promise<number> {
  const [row] = await executor
    .select({
      max: sql<number | null>`max(${netWorthAccounts.sortOrder})::int`,
    })
    .from(netWorthAccounts)
    .where(ownedFilter(netWorthAccounts, scope))
  return (row?.max ?? 0) + 1
}

// ---------------------------------------------------------------------------
// Snapshot writes (transactional)
// ---------------------------------------------------------------------------

/** The (account, date) snapshot for update — the AC10.2 upsert key. */
export async function lockSnapshot(
  scope: Scope,
  accountId: string,
  asOfDate: string,
  tx: NetWorthWrite,
): Promise<SnapshotRow | undefined> {
  const [row] = await tx
    .select()
    .from(netWorthSnapshots)
    .where(
      ownedFilter(
        netWorthSnapshots,
        scope,
        eq(netWorthSnapshots.accountId, accountId),
        eq(netWorthSnapshots.asOfDate, asOfDate),
      ),
    )
    .for('update')
  return row
}

export async function insertSnapshot(
  scope: Scope,
  values: NewSnapshot,
  tx: NetWorthWrite,
): Promise<SnapshotRow> {
  const rows = await tx
    .insert(netWorthSnapshots)
    .values(ownedValues(scope, values))
    .returning()
  if (!rows[0]) throw new Error('net_worth_snapshots insert returned no row')
  return rows[0]
}

export async function updateSnapshotById(
  scope: Scope,
  id: string,
  changes: Pick<NewSnapshot, 'balanceMinor' | 'currency' | 'updatedAt'>,
  tx: NetWorthWrite,
): Promise<SnapshotRow | undefined> {
  const [row] = await tx
    .update(netWorthSnapshots)
    .set(changes)
    .where(ownedFilter(netWorthSnapshots, scope, eq(netWorthSnapshots.id, id)))
    .returning()
  return row
}

export async function writeRevision(
  scope: Scope,
  values: Omit<NewRevision, 'userId' | 'id'>,
  tx: NetWorthWrite,
): Promise<void> {
  await tx
    .insert(entityRevisions)
    .values(ownedValues(scope, { id: crypto.randomUUID(), ...values }))
}

/* ------------------------------------------------------------------ *
 * Edit history and Trash (task 8.5, AC14.1/AC14.2). Same ownership
 * discipline as above; the service caps and shapes the results.
 * ------------------------------------------------------------------ */

/** One account's revision history, newest first (ADR-0015), capped. */
export async function listAccountRevisions(
  scope: Scope,
  entityType: string,
  accountId: string,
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
        eq(entityRevisions.entityId, accountId),
      ),
    )
    .orderBy(desc(entityRevisions.createdAt), desc(entityRevisions.id))
    .limit(limit)
}

/** Clears archived_at — unarchiveAccount's write (updateAccountById's
 * change set does not include the archive column). */
export async function restoreAccountById(
  scope: Scope,
  id: string,
  now: Date,
  tx: NetWorthWrite,
): Promise<AccountRow | undefined> {
  const [row] = await tx
    .update(netWorthAccounts)
    .set({ archivedAt: null, updatedAt: now })
    .where(ownedFilter(netWorthAccounts, scope, eq(netWorthAccounts.id, id)))
    .returning()
  return row
}

/** Hard delete of a snapshot-less archived account; guarded by the service. */
export async function deleteAccountById(
  scope: Scope,
  id: string,
  tx: NetWorthWrite,
): Promise<boolean> {
  const [row] = await tx
    .delete(netWorthAccounts)
    .where(ownedFilter(netWorthAccounts, scope, eq(netWorthAccounts.id, id)))
    .returning({ id: netWorthAccounts.id })
  return row !== undefined
}

/** Ledger counts for the purge guard / canPurge flag (RESTRICT FK). */
export async function snapshotCountsByAccount(
  scope: Scope,
  accountIds: string[],
  executor: DbExecutor = db,
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (accountIds.length === 0) return map
  const rows = await executor
    .select({
      accountId: netWorthSnapshots.accountId,
      count: sql<number>`count(*)::int`,
    })
    .from(netWorthSnapshots)
    .where(
      ownedFilter(
        netWorthSnapshots,
        scope,
        inArray(netWorthSnapshots.accountId, accountIds),
      ),
    )
    .groupBy(netWorthSnapshots.accountId)
  for (const row of rows) map.set(row.accountId, row.count)
  return map
}

/** Trashed accounts (archived_at set), newest archive first (AC14.1). */
export async function listArchivedAccounts(
  scope: Scope,
  limit: number,
): Promise<AccountRow[]> {
  return db
    .select()
    .from(netWorthAccounts)
    .where(
      ownedFilter(
        netWorthAccounts,
        scope,
        isNotNull(netWorthAccounts.archivedAt),
      ),
    )
    .orderBy(desc(netWorthAccounts.archivedAt), asc(netWorthAccounts.id))
    .limit(limit)
}

/**
 * Serialize net-worth writes per user, even when that user has no rows to
 * lock (same shape as the other features' write transactions).
 */
export function inWriteTransaction<T>(
  scope: Scope,
  run: (tx: NetWorthWrite) => Promise<T>,
): Promise<T> {
  return db.transaction(
    async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`net-worth:${scope.userId}`}::text, 0))`,
      )
      return run(tx)
    },
    { isolationLevel: 'read committed' },
  )
}
