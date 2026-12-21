/**
 * Transactions, tags and their join table (Architecture §4, ADR-0009
 * appendix). Soft delete per ADR-0015: `deleted_at` hides rows from every
 * list and aggregate; Trash and restore live in the transactions service.
 *
 * Ownership per ADR-0004: user_id not null → users(id) on delete cascade and
 * unique (id, user_id) so child tables can reference (id, user_id)
 * composites. The category reference is a composite foreign key
 * (category_id, user_id) → categories(id, user_id) ON DELETE RESTRICT: the
 * database itself makes a cross-user link or an orphaned transaction
 * impossible (AC2.5).
 *
 * Recurring columns (`recurring_rule_id`, `recurring_occurrence_id`) carry
 * the Phase 4 composite foreign keys to recurring_rules / recurring_occurrences,
 * `unique (recurring_occurrence_id)` (at most one transaction per ledger row)
 * and the (user_id, recurring_rule_id) index for per-rule queries (§6). Both
 * nullable: null = manual entry. The FKs are ON DELETE RESTRICT — the ledger
 * row outlives its transaction (see recurring.ts).
 *
 * Money per ADR-0005: amount_minor bigint (> 0) beside currency char(3),
 * parsed only via parseAmount() and never summed across currencies.
 * Dates per ADR-0006: `date` is a Postgres date read/written as an ISO
 * `YYYY-MM-DD` string.
 */
import { sql } from 'drizzle-orm'
import {
  boolean,
  bigint,
  char,
  check,
  date,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core'

import { paymentCards } from './payment-cards'
import { users } from './auth'
import { categories } from './categories'
// Circular with recurring.ts is safe: drizzle stores each table's
// constraint/index callback and only runs it after both modules evaluate.
import { recurringOccurrences, recurringRules } from './recurring'

export const transactionKindEnum = pgEnum('transaction_kind', [
  'expense',
  'income',
  'transfer',
])

export const transactions = pgTable(
  'transactions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: transactionKindEnum('kind').notNull(),
    /** Integer paise (ADR-0005); a plain number in TypeScript. */
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    /** ISO `YYYY-MM-DD` string (ADR-0006). */
    date: date('date', { mode: 'string' }).notNull(),
    /** Composite FK below keeps (category_id, user_id) pairs valid. */
    paymentMethod: text('payment_method').$type<'cash_bank' | 'card'>(),
    cardId: text('card_id'),
    categoryId: text('category_id'),
    isInvestment: boolean('is_investment').notNull().default(false),
    isRefund: boolean('is_refund').notNull().default(false),
    notes: text('notes'),
    /** Phase 4 FK (recurring_rule_id, user_id) → recurring_rules below. Null = manual entry. */
    recurringRuleId: text('recurring_rule_id'),
    /** Phase 4 FK + unique index below — at most one transaction per ledger row. */
    recurringOccurrenceId: text('recurring_occurrence_id'),
    /** ADR-0015 soft delete: set by softDelete, cleared by restore. */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  // Explicit return type: the callbacks reference the recurring tables,
  // whose own callbacks reference this table — without the annotation,
  // TypeScript's return-type inference walks the mutual reference and
  // reports TS7022 on both tables (see recurring.ts for the mirror side).
  (t): PgTableExtraConfigValue[] => [
    // Unique CONSTRAINT (not a bare index): transaction_tags references
    // (id, user_id) with a composite foreign key, and PostgreSQL can only
    // target a unique constraint. Same for tags.id below.
    foreignKey({
      name: 'transactions_card_owner_fk',
      columns: [t.cardId, t.userId],
      foreignColumns: [paymentCards.id, paymentCards.userId],
    }).onDelete('restrict'),
    index('transactions_user_card_idx').on(t.userId, t.cardId, t.date),
    check(
      'transactions_payment_check',
      sql`(
      ((
      (${t.kind} = 'income' and coalesce(${t.paymentMethod}, 'cash_bank') = 'cash_bank' and ${t.cardId} is null)
      or (${t.kind} = 'expense' and (
        (coalesce(${t.paymentMethod}, 'cash_bank') = 'cash_bank' and ${t.cardId} is null)
        or (${t.paymentMethod} is not distinct from 'card' and ${t.cardId} is not null)
      ))
    ) and ${t.categoryId} is not null and (not ${t.isRefund} or ${t.cardId} is not null))
      or (${t.kind} = 'transfer' and ${t.categoryId} is null and ${t.cardId} is not null
        and ${t.paymentMethod} is not distinct from 'cash_bank' and not ${t.isRefund}
        and ${t.recurringRuleId} is null and ${t.recurringOccurrenceId} is null)
    )`,
    ),
    unique('transactions_id_user_id_unique').on(t.id, t.userId),
    index('transactions_user_date_idx').on(t.userId, t.date),
    index('transactions_user_category_idx').on(t.userId, t.categoryId),
    index('transactions_user_rule_idx').on(t.userId, t.recurringRuleId),
    // At most one transaction per ledger occurrence (nullable → multiple
    // NULLs allowed, so manual entries are unaffected).
    uniqueIndex('transactions_recurring_occurrence_id_unique').on(
      t.recurringOccurrenceId,
    ),
    check(
      'transactions_amount_minor_positive_check',
      sql`${t.amountMinor} > 0`,
    ),
    check(
      'transactions_notes_length_check',
      sql`char_length(${t.notes}) <= 500`,
    ),
    foreignKey({
      name: 'transactions_category_id_user_id_categories_id_user_id_fk',
      columns: [t.categoryId, t.userId],
      foreignColumns: [categories.id, categories.userId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'transactions_recurring_rule_id_user_id_recurring_rules_id_user_id_fk',
      columns: [t.recurringRuleId, t.userId],
      foreignColumns: [recurringRules.id, recurringRules.userId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'transactions_recurring_occurrence_id_user_id_recurring_occurrences_id_user_id_fk',
      columns: [t.recurringOccurrenceId, t.userId],
      foreignColumns: [recurringOccurrences.id, recurringOccurrences.userId],
    }).onDelete('restrict'),
  ],
)

/**
 * Free-form labels (AC3.1). Names are unique per user case-insensitively —
 * the same invariant shape as category names.
 */
export const tags = pgTable(
  'tags',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('tags_id_user_id_unique').on(t.id, t.userId),
    uniqueIndex('tags_user_lower_name_unique').on(
      t.userId,
      sql`lower(${t.name})`,
    ),
  ],
)

/**
 * Many-to-many between transactions and tags, always within ONE user:
 * both foreign keys are composites (…, user_id) with ON DELETE CASCADE, so
 * links can never cross users and die with their transaction or tag.
 *
 * The natural key is (transaction_id, tag_id). The extra `id` column with
 * unique (id, user_id) keeps the ADR-0004 ownership invariant the schema
 * guard enforces on every application table.
 */
export const transactionTags = pgTable(
  'transaction_tags',
  {
    id: text('id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    transactionId: text('transaction_id').notNull(),
    tagId: text('tag_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'transaction_tags_pk',
      columns: [t.transactionId, t.tagId],
    }),
    unique('transaction_tags_id_user_id_unique').on(t.id, t.userId),
    index('transaction_tags_user_tag_idx').on(t.userId, t.tagId),
    foreignKey({
      name: 'transaction_tags_transaction_id_user_id_transactions_id_user_id_fk',
      columns: [t.transactionId, t.userId],
      foreignColumns: [transactions.id, transactions.userId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'transaction_tags_tag_id_user_id_tags_id_user_id_fk',
      columns: [t.tagId, t.userId],
      foreignColumns: [tags.id, tags.userId],
    }).onDelete('cascade'),
  ],
)
