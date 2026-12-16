/**
 * MCP repository (Architecture §3) — the ONLY file that queries the
 * mcp_requests, mcp_rate_limits, oauth_consents and oauth_clients tables
 * (and reads the users row for display preferences, the same convention the
 * recurring/budgets repos use). Every application-table statement goes
 * through ownedFilter / ownedValues; oauth_consents and users have no
 * user_id column, so the scope IS the row (`user_id = scope.userId` /
 * `id = scope.userId` is the ownership filter).
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { ExtractTablesWithRelations } from 'drizzle-orm'
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'

import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  mcpRateLimits,
  mcpRequests,
  oauthClients,
  oauthConsents,
  users,
} from '../../../db/schema'
import type * as schema from '../../../db/schema'

/**
 * Structurally identical to the transactions repo's TransactionWrite (same
 * generic instantiation over the same schema) — the MCP claim + write +
 * store sequence runs inside ONE transaction that the MCP service opens
 * here, and the shared transactions write core accepts it unchanged.
 */
export type McpTransactionWrite = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>

type DbExecutor = typeof db | McpTransactionWrite

/** The committed exactly-once claim: the key, the pinned arguments, the receipt. */
export interface McpClaimRow {
  requestId: string
  argsDigest: string
  /** The stored receipt (McpReceipt shape), null only mid-transaction. */
  result: unknown
}

const claimProjection = {
  requestId: mcpRequests.requestId,
  argsDigest: mcpRequests.argsDigest,
  result: mcpRequests.result,
}

/** The user's exactly-once claim for a requestId, if any. */
export async function findClaim(
  scope: Scope,
  requestId: string,
  executor: DbExecutor = db,
): Promise<McpClaimRow | undefined> {
  const [row] = await executor
    .select(claimProjection)
    .from(mcpRequests)
    .where(
      ownedFilter(mcpRequests, scope, eq(mcpRequests.requestId, requestId)),
    )
    .limit(1)
  return row
}

/**
 * Claims the idempotency key inside the caller's write transaction. Returns
 * the fresh row when THIS call won the key, undefined when a committed (or
 * in-flight, then committed) claim already holds it — the caller then
 * replays the committed receipt or conflicts on the digest.
 */
export async function insertClaim(
  scope: Scope,
  values: { requestId: string; argsDigest: string },
  tx: McpTransactionWrite,
): Promise<McpClaimRow | undefined> {
  const [row] = await tx
    .insert(mcpRequests)
    .values(
      ownedValues(scope, {
        id: crypto.randomUUID(),
        requestId: values.requestId,
        argsDigest: values.argsDigest,
        result: null,
      }),
    )
    .onConflictDoNothing({
      target: [mcpRequests.userId, mcpRequests.requestId],
    })
    .returning(claimProjection)
  return row
}

/** Stores the receipt on a claim THIS call won, inside the same transaction. */
export async function storeClaimResult(
  scope: Scope,
  requestId: string,
  result: unknown,
  now: Date,
  tx: McpTransactionWrite,
): Promise<void> {
  await tx
    .update(mcpRequests)
    .set({ result, updatedAt: now })
    .where(
      ownedFilter(mcpRequests, scope, eq(mcpRequests.requestId, requestId)),
    )
}

/** The users row's display preferences (time zone + date format). */
export async function findUserDisplayPrefs(
  scope: Scope,
): Promise<{ timeZone: string; dateFormat: string } | undefined> {
  const [row] = await db
    .select({ timeZone: users.timeZone, dateFormat: users.dateFormat })
    .from(users)
    // The scope IS the user row (users has no user_id column — see header).
    .where(eq(users.id, scope.userId))
    .limit(1)
  return row
}

/**
 * The grant-revocation check (plan step 2): an ACTIVE oauth_consents row
 * for (user, client) must exist before any JSON-RPC dispatch. Deleting the
 * row (the Settings Disconnect action) therefore cuts off outstanding
 * access tokens immediately — the route answers 401 so the client
 * re-authorizes.
 */
export async function hasActiveGrant(
  scope: Scope,
  clientId: string,
): Promise<boolean> {
  if (clientId === '') return false
  const [row] = await db
    .select({ id: oauthConsents.id })
    .from(oauthConsents)
    .where(
      and(
        eq(oauthConsents.userId, scope.userId),
        eq(oauthConsents.clientId, clientId),
      ),
    )
    .limit(1)
  return row !== undefined
}

/** Display name per client id (unknown ids map to null — shown as claims). */
export async function findClientNames(
  clientIds: string[],
): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>()
  if (clientIds.length === 0) return map
  const rows = await db
    .select({ clientId: oauthClients.clientId, name: oauthClients.name })
    .from(oauthClients)
    .where(inArray(oauthClients.clientId, clientIds))
  for (const id of clientIds) {
    map.set(id, rows.find((row) => row.clientId === id)?.name ?? null)
  }
  return map
}

export interface RateLimitVerdict {
  count: number
  /** When the CURRENT window opened (instant, not a calendar day). */
  windowStartedAt: Date
}

/**
 * The per-user tools/call counter, ONE upsert so every server instance
 * agrees without read-modify-write races: inside an expired window the
 * counter resets to 1 and the window restarts at `now`; otherwise it
 * increments. The unique user key is the conflict target.
 */
export async function bumpToolCallUsage(
  scope: Scope,
  now: Date,
  windowStart: Date,
): Promise<RateLimitVerdict> {
  const [row] = await db
    .insert(mcpRateLimits)
    .values(
      ownedValues(scope, {
        id: crypto.randomUUID(),
        count: 1,
        windowStartedAt: now,
        updatedAt: now,
      }),
    )
    .onConflictDoUpdate({
      target: mcpRateLimits.userId,
      set: {
        updatedAt: now,
        count: sql`case
          when ${mcpRateLimits.windowStartedAt} <= ${windowStart} then 1
          else ${mcpRateLimits.count} + 1 end`,
        windowStartedAt: sql`case
          when ${mcpRateLimits.windowStartedAt} <= ${windowStart} then ${now}
          else ${mcpRateLimits.windowStartedAt} end`,
      },
    })
    .returning({
      count: mcpRateLimits.count,
      windowStartedAt: mcpRateLimits.windowStartedAt,
    })
  if (!row) throw new Error('mcp_rate_limits upsert returned no row')
  return row
}

/**
 * Serializes MCP writes per user (same shape as the transactions repo): the
 * advisory lock is taken even on first use, so concurrent retries of one
 * requestId line up on the claim insert instead of racing. Read committed —
 * the claim insert is the serialization point, and the replay read that
 * follows a lost race must see the winner's committed row.
 */
export function inMcpTransaction<T>(
  scope: Scope,
  run: (tx: McpTransactionWrite) => Promise<T>,
): Promise<T> {
  async function locked(tx: McpTransactionWrite): Promise<T> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`mcp:${scope.userId}`}::text, 0))`,
    )
    return run(tx)
  }
  return db.transaction(locked, { isolationLevel: 'read committed' })
}
