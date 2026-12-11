/**
 * Recurring repository — the ONLY file that queries recurring_rules,
 * recurring_occurrences and the users run-stamp column (Architecture §3).
 * Every user-data statement goes through `ownedFilter` / `ownedValues`
 * (ADR-0004) — with one deliberate exception documented on
 * `listUserIdsWithActiveRules` below. Business rules live in materialize.ts
 * and service.ts.
 */
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { ExtractTablesWithRelations } from 'drizzle-orm'
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import { recurringOccurrences, recurringRules, users } from '../../../db/schema'
import type * as schema from '../../../db/schema'

export type RecurringRuleRow = typeof recurringRules.$inferSelect

/** Same generic instantiation as the transactions repo's write handle. */
export type TransactionWrite = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>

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
