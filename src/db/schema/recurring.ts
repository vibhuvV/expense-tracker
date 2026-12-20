/**
 * Recurring rules and the occurrences ledger (Architecture §4/§6, ADR-0007).
 * A rule is a schedule anchored on `start_date`; `generate_from_date` is the
 * first date that may be materialised (max(start_date, today) on creation, so
 * no backfill — AC5.7; reset to today on resume — AC5.5). `end_date` is
 * INCLUSIVE (AC5.5). Cancel is terminal; pause/resume never touch the ledger.
 *
 * The ledger (`recurring_occurrences`) is the idempotency key of the
 * materialiser: unique (rule_id, due_date) means "insert first with ON
 * CONFLICT DO NOTHING" can only ever post one transaction per due date, even
 * across weeks of missed runs or racing requests (AC5.3). It snapshots the
 * rule's amount and currency at generation, so later rule edits (AC5.6) and
 * even rule cancellation keep history interpretable. `transaction_id` links
 * the posted transaction; RESTRICT keeps the ledger from being silently
 * destroyed by a purge — the ledger row must outlive the transaction
 * (soft delete via deleted_at, ADR-0015) or history regenerates.
 *
 * A rule that has generated transactions cannot be deleted, only cancelled
 * (AC5.10): the composite FK from transactions makes the service's rule
 * enforceable, and `deleted_at` (ADR-0015) covers delete/restore of
 * transaction-free rules through Trash.
 *
 * Ownership per ADR-0004: user_id not null → users(id) on delete cascade,
 * unique (id, user_id) table constraints, and composite foreign keys
 * (parent_id, user_id) ON DELETE RESTRICT to categories, rules and
 * transactions — the database itself makes cross-user links impossible.
 *
 * Money per ADR-0005: integer paise beside currency char(3), never summed
 * across currencies. Dates per ADR-0006: `date` columns are ISO `YYYY-MM-DD`
 * strings in TypeScript, never JS Date.
 */
import { sql } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  date,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core'

import { paymentCards } from './payment-cards'
import { users } from './auth'
import { categories } from './categories'
import { transactions } from './transactions'
// The enums DERIVE from the feature's shared tuples (task 4.4, architect
// finding 4) — contracts.ts imports nothing, so the schema adds no
// dependencies and the Zod schemas and the engine share the exact same
// unions (type-equality-tested in tests/unit/recurring/contracts.test.ts).
import {
  RECURRING_FREQUENCIES,
  RECURRING_KINDS,
  RECURRING_STATUSES,
} from '../../features/recurring/contracts'

export const recurringKindEnum = pgEnum('recurring_kind', RECURRING_KINDS)

export const recurringFrequencyEnum = pgEnum(
  'recurring_frequency',
  RECURRING_FREQUENCIES,
)

export const recurringStatusEnum = pgEnum(
  'recurring_status',
  RECURRING_STATUSES,
)

export const recurringRules = pgTable(
  'recurring_rules',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: recurringKindEnum('kind').notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    /** Integer paise (ADR-0005); a plain number in TypeScript. */
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    /** Composite FK below keeps (category_id, user_id) pairs valid. */
    paymentMethod: text('payment_method').$type<'cash_bank' | 'card'>(),
    cardId: text('card_id'),
    categoryId: text('category_id').notNull(),
    frequency: recurringFrequencyEnum('frequency').notNull(),
    /** The schedule anchor: the first due date and the month-day source. */
    startDate: date('start_date', { mode: 'string' }).notNull(),
    /** INCLUSIVE last due date (AC5.5); null = open-ended. */
    endDate: date('end_date', { mode: 'string' }),
    /** First date the materialiser may generate (no backfill, AC5.7). */
    generateFromDate: date('generate_from_date', { mode: 'string' }).notNull(),
    status: recurringStatusEnum('status').notNull(),
    /** The day pause happened (informational; resume resets generate_from_date). */
    pausedOn: date('paused_on', { mode: 'string' }),
    /** Terminal cancel day (AC5.5); set once, never cleared. */
    cancelledOn: date('cancelled_on', { mode: 'string' }),
    /** ADR-0015 soft delete; only rules without generated transactions. */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  // Explicit return type: with mutual table references (transactions ⇄
  // occurrences) TypeScript otherwise tries to infer this callback's return
  // type from its body and walks into the sibling table mid-inference
  // (TS7022). The annotation keeps the checking order acyclic.
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recurring_rules_card_owner_fk',
      columns: [t.cardId, t.userId],
      foreignColumns: [paymentCards.id, paymentCards.userId],
    }).onDelete('restrict'),
    index('recurring_rules_user_card_idx').on(t.userId, t.cardId),
    check(
      'recurring_rules_payment_check',
      sql`(
      (${t.kind} = 'income' and coalesce(${t.paymentMethod}, 'cash_bank') = 'cash_bank' and ${t.cardId} is null)
      or (${t.kind} = 'expense' and (
        (coalesce(${t.paymentMethod}, 'cash_bank') = 'cash_bank' and ${t.cardId} is null)
        or (${t.paymentMethod} is not distinct from 'card' and ${t.cardId} is not null)
      ))
    )`,
    ),
    unique('recurring_rules_id_user_id_unique').on(t.id, t.userId),
    // The materialiser's per-user rule load and the cron's DISTINCT user_id
    // list hit active rules only — a partial index keeps trashed and paused
    // rows out of the hot path (finding 2, Architecture §6).
    index('recurring_rules_user_active_idx')
      .on(t.userId)
      .where(sql`${t.status} = 'active' and ${t.deletedAt} is null`),
    check(
      'recurring_rules_amount_minor_positive_check',
      sql`${t.amountMinor} > 0`,
    ),
    check(
      'recurring_rules_end_date_after_start_date_check',
      sql`${t.endDate} is null or ${t.endDate} >= ${t.startDate}`,
    ),
    foreignKey({
      name: 'recurring_rules_category_id_user_id_categories_id_user_id_fk',
      columns: [t.categoryId, t.userId],
      foreignColumns: [categories.id, categories.userId],
    }).onDelete('restrict'),
  ],
)

/**
 * The ledger: one row per (rule, due date) that the materialiser generated
 * (or is generating). unique (rule_id, due_date) IS the idempotency key
 * (ADR-0007) — the materialiser inserts it with ON CONFLICT DO NOTHING and
 * only a returned row posts the transaction. The snapshot columns freeze
 * amount and currency at generation (AC5.6). `transaction_id` stays null
 * only inside the not-yet-committed window between the two inserts.
 */
export const recurringOccurrences = pgTable(
  'recurring_occurrences',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Composite FK below keeps (rule_id, user_id) pairs valid. */
    ruleId: text('rule_id').notNull(),
    /** ISO `YYYY-MM-DD` string (ADR-0006) — the original due date. */
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    /** Snapshot of the rule's amount at generation (ADR-0005/§6). */
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    /** The posted transaction; composite FK below, RESTRICT (see file head). */
    transactionId: text('transaction_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique('recurring_occurrences_id_user_id_unique').on(t.id, t.userId),
    // THE idempotency key (ADR-0007). A unique index suffices: nothing
    // references (rule_id, due_date) as a foreign key target.
    uniqueIndex('recurring_occurrences_rule_due_date_unique').on(
      t.ruleId,
      t.dueDate,
    ),
    index('recurring_occurrences_user_due_date_idx').on(t.userId, t.dueDate),
    check(
      'recurring_occurrences_amount_minor_positive_check',
      sql`${t.amountMinor} > 0`,
    ),
    foreignKey({
      name: 'recurring_occurrences_rule_id_user_id_recurring_rules_id_user_id_fk',
      columns: [t.ruleId, t.userId],
      foreignColumns: [recurringRules.id, recurringRules.userId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recurring_occurrences_transaction_id_user_id_transactions_id_user_id_fk',
      columns: [t.transactionId, t.userId],
      foreignColumns: [transactions.id, transactions.userId],
    }).onDelete('restrict'),
  ],
)
