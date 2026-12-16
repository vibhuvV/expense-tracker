/**
 * MCP connector tables (Phase 10, docs/MCP_IMPLEMENTATION_PLAN.md step 3).
 * APPLICATION-OWNED — unlike the Better Auth plugin tables these carry the
 * full ADR-0004 ownership contract (user_id NOT NULL → users cascade,
 * unique (id, user_id)) and every query goes through owned()/ownedValues.
 *
 * mcp_requests is the exactly-once ledger behind `add_transaction`: one row
 * per (user, requestId). The row is CLAIMED inside the same transaction that
 * writes the entry (insert … on conflict do nothing), `args_digest` pins the
 * sha-256 of the canonical VALIDATED arguments, and `result` holds the
 * minimal receipt — so a retried call returns the ORIGINAL receipt and
 * reuse with different arguments is a hard conflict. Any failure rolls the
 * claim back with the write, leaving the key free for a corrected retry.
 *
 * mcp_rate_limits is the per-user tools/call counter shared across server
 * instances (single upsert on the unique user key — no read-modify-write).
 */
import {
  char,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

import { users } from './auth'

export const mcpRequests = pgTable(
  'mcp_requests',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The client-chosen idempotency key (one UUID per INTENDED entry). */
    requestId: uuid('request_id').notNull(),
    /** sha-256 hex of the canonical VALIDATED tool arguments. */
    argsDigest: char('args_digest', { length: 64 }).notNull(),
    /** The stored receipt (null only between claim and store, never at commit). */
    result: jsonb('result'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Set when the receipt is stored on the claim (same transaction). */
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('mcp_requests_id_user_id_unique').on(t.id, t.userId),
    // The idempotency key: one claim per (user, requestId).
    uniqueIndex('mcp_requests_user_request_unique').on(t.userId, t.requestId),
  ],
)

export const mcpRateLimits = pgTable(
  'mcp_rate_limits',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Calls made inside the current window (reset to 1 by the upsert). */
    count: integer('count').notNull(),
    /** When the current window opened; the upsert rolls it forward. */
    windowStartedAt: timestamp('window_started_at', {
      withTimezone: true,
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Every upsert touches the row (even a same-window increment). */
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('mcp_rate_limits_id_user_id_unique').on(t.id, t.userId),
    // One counter row per user — the upsert conflict target.
    uniqueIndex('mcp_rate_limits_user_unique').on(t.userId),
  ],
)
