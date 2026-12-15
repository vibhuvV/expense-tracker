/**
 * Budgets (Architecture §4, task 6.1, AC8.1–AC8.6). A budget is a
 * TIME-SCOPED setting: one row per (user, category, month) with
 * `effective_from` = that month's first day. `listForMonth` applies the row
 * with the GREATEST effective_from ≤ the viewed month's first day, so
 * changing a budget mid-month writes a new row for the current month and
 * every earlier month keeps the row it had (AC8.3).
 *
 * `archived_at` (ADR-0015 shape) soft-removes a budget: the rows stop
 * applying everywhere and a later `setBudget` restores/re-creates the month
 * row. History stays in the revision log (entity_revisions, 'budget').
 *
 * Ownership per ADR-0004: user_id not null → users(id) on delete cascade
 * and unique (id, user_id) table constraint; the category reference is the
 * composite foreign key (category_id, user_id) → categories(id, user_id)
 * ON DELETE RESTRICT — a cross-user link or an orphaned budget is
 * impossible at the database level.
 *
 * Money per ADR-0005: amount_minor bigint (> 0) beside currency char(3),
 * never summed across currencies. Dates per ADR-0006: `date` columns are
 * ISO `YYYY-MM-DD` strings; effective_from is always a month's first day
 * (enforced by the check constraint).
 */
import { sql } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  date,
  foreignKey,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { users } from './auth'
import { categories } from './categories'

export const budgets = pgTable(
  'budgets',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Composite FK below keeps (category_id, user_id) pairs valid. */
    categoryId: text('category_id').notNull(),
    /** Integer paise (ADR-0005); a plain number in TypeScript. */
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    /** First day of the month this row governs (ADR-0006 ISO string). */
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    /** ADR-0015 soft removal; set by removeBudget, cleared by a re-set. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('budgets_id_user_id_unique').on(t.id, t.userId),
    // One row per (user, category, month) — setBudget upserts against it:
    // a second change within the same month UPDATES this row (AC8.3 keeps
    // one value per month), and a re-set after a remove finds it again.
    uniqueIndex('budgets_user_category_effective_from_unique').on(
      t.userId,
      t.categoryId,
      t.effectiveFrom,
    ),
    // The month-selection query (greatest effective_from ≤ month start,
    // not archived) is served by the unique index above; nothing extra.
    check(
      'budgets_amount_minor_positive_check',
      sql`${t.amountMinor} > 0`,
    ),
    // A budget is monthly: effective_from must BE a month's first day.
    // The date → timestamp cast is local midnight (no zone in play).
    check(
      'budgets_effective_from_month_start_check',
      sql`${t.effectiveFrom} = date_trunc('month', ${t.effectiveFrom}::timestamp)::date`,
    ),
    foreignKey({
      name: 'budgets_category_id_user_id_categories_id_user_id_fk',
      columns: [t.categoryId, t.userId],
      foreignColumns: [categories.id, categories.userId],
    }).onDelete('restrict'),
  ],
)
