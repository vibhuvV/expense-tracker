/**
 * Net worth (Architecture §4, task 7.1, AC10.1–AC10.6). An account is a
 * manual balance tracker: `net_worth_snapshots` stores one SIGNED balance
 * per (account, date) exactly as entered — a liability's balance is the
 * amount owed (positive when you owe, negative only for a credit); there is
 * no absolute-value helpfulness anywhere, and the net arithmetic
 * (assets − liabilities) lives in features/net-worth/assemble.ts. A
 * paid-off balance (zero) is a real fact.
 *
 * `archived_at` (ADR-0015 shape, like budgets) soft-archives an account:
 * it leaves the CURRENT totals but its snapshots stay in every historical
 * view (AC10.4 — an account counts from its first snapshot, forever).
 *
 * The snapshot is the append-log of record (one dated fact per account and
 * day): the upsert key is unique (user_id, account_id, as_of_date) — saving
 * a date again overwrites that date's snapshot (AC10.2). Corrections are
 * audited in entity_revisions, not by versioning rows here.
 *
 * Ownership per ADR-0004: user_id not null → users(id) on delete cascade,
 * unique (id, user_id) table constraint, and the composite foreign key
 * (account_id, user_id) → net_worth_accounts(id, user_id) ON DELETE
 * RESTRICT — a cross-user snapshot is impossible at the database level.
 *
 * Money per ADR-0005: balance_minor bigint (signed) beside currency
 * char(3) on BOTH tables (the snapshot carries the account's currency, so
 * a per-currency read never has to join to check it); never summed across
 * currencies. Dates per ADR-0006: `date` columns are ISO `YYYY-MM-DD`
 * strings, never JS Date.
 */
import { sql } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { users } from './auth'
// The enums DERIVE from the feature's shared tuples (recurring/goals
// pattern): contracts.ts imports nothing, so the Zod schemas and the pgEnums
// share the exact same union.
import {
  ACCOUNT_KINDS,
  ACCOUNT_TYPES,
} from '../../features/net-worth/contracts'
import { MAX_AMOUNT_MINOR } from '../../lib/money'

export const accountTypeEnum = pgEnum('account_type', ACCOUNT_TYPES)
export const accountKindEnum = pgEnum('account_kind', ACCOUNT_KINDS)

export const netWorthAccounts = pgTable(
  'net_worth_accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: accountTypeEnum('type').notNull(),
    kind: accountKindEnum('kind').notNull(),
    /** Iteration 1 is single-currency (INR); the column is ready for more. */
    currency: char('currency', { length: 3 }).notNull(),
    /** Display order on the page; the service appends (current max + 1). */
    sortOrder: integer('sort_order').notNull().default(0),
    notes: text('notes'),
    /** ADR-0015 soft archive: out of current totals, never out of history. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('net_worth_accounts_id_user_id_unique').on(t.id, t.userId),
    check(
      'net_worth_accounts_name_length_check',
      sql`char_length(${t.name}) <= 40`,
    ),
    check(
      'net_worth_accounts_notes_length_check',
      sql`${t.notes} is null or char_length(${t.notes}) <= 500`,
    ),
  ],
)

export const netWorthSnapshots = pgTable(
  'net_worth_snapshots',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Composite FK below keeps (account_id, user_id) pairs valid. */
    accountId: text('account_id').notNull(),
    /** ISO `YYYY-MM-DD` (ADR-0006) — the day the balance was true. */
    asOfDate: date('as_of_date', { mode: 'string' }).notNull(),
    /** SIGNED paise, as entered (ADR-0005): owed balances > 0, credits < 0, zero = paid off. */
    balanceMinor: bigint('balance_minor', { mode: 'number' }).notNull(),
    /** Always the account's currency — written by the service, never input. */
    currency: char('currency', { length: 3 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('net_worth_snapshots_id_user_id_unique').on(t.id, t.userId),
    // The AC10.2 upsert key: exactly one snapshot per (account, day) —
    // re-saving a date overwrites this row instead of adding another.
    uniqueIndex('net_worth_snapshots_user_account_date_unique').on(
      t.userId,
      t.accountId,
      t.asOfDate,
    ),
    // The as-of reads (latest snapshot ≤ a date, per account) and the
    // generate_series month axis (Architecture §8) filter on the user and
    // the date first.
    index('net_worth_snapshots_user_date_idx').on(t.userId, t.asOfDate),
    // Signed balances may be huge (₹3 crore = 3e12 paise) but must stay in
    // the safe-integer range the INT8 parser can return exactly (ADR-0005).
    // The bounds are built as literal TEXT (sql.raw): drizzle-kit serialises
    // interpolated JS values as $1/$2 bind placeholders, which cannot run in
    // a migration file (BACKLOG #41's read-and-normalise pass). One raw
    // string keeps the ceiling single-sourced with lib/money.
    check(
      'net_worth_snapshots_balance_minor_range_check',
      sql.raw(
        `"net_worth_snapshots"."balance_minor" between ${-MAX_AMOUNT_MINOR} and ${MAX_AMOUNT_MINOR}`,
      ),
    ),
    foreignKey({
      name: 'net_worth_snapshots_account_id_user_id_net_worth_accounts_id_user_id_fk',
      columns: [t.accountId, t.userId],
      foreignColumns: [netWorthAccounts.id, netWorthAccounts.userId],
    }).onDelete('restrict'),
  ],
)
