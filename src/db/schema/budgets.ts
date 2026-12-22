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
 *
 * Periods (BUD-01, task 4.2): `period_kind` selects monthly reset (the
 * default — existing rows keep their behaviour), rollover carry-forward or
 * annual year coverage; `opening_carry_minor` is the explicit opening
 * carry-in typed on a run's FIRST rollover row and `carry_cap_minor` its
 * optional ceiling, with checks keeping both at zero/null on every other
 * kind. The derived carry itself is never stored — the pure fold in
 * features/budgets/periods.ts computes it on read (plan decision D4).
 */
import { sql } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  date,
  foreignKey,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { users } from './auth'
import { categories } from './categories'
// The enum DERIVES from the feature's shared tuple (the recurring pattern):
// contracts.ts imports only zod, so the schema adds no dependencies and the
// pgEnum, the Zod contracts and the fold share the exact same union.
import { BUDGET_PERIOD_KINDS } from '../../features/budgets/contracts'

export const budgetPeriodKindEnum = pgEnum(
  'budget_period_kind',
  BUDGET_PERIOD_KINDS,
)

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
    /** BUD-01: monthly reset (default), rollover carry or annual year. */
    periodKind: budgetPeriodKindEnum('period_kind')
      .notNull()
      .default('monthly'),
    /** Explicit opening carry-in of a rollover run's FIRST row (BUD-01
     * rule 3) — typed by the user, never computed; zero elsewhere (checked). */
    openingCarryMinor: bigint('opening_carry_minor', { mode: 'number' })
      .notNull()
      .default(0),
    /** Ceiling on what a rollover month may carry out; null = uncapped
     * (only ever set on rollover rows, > 0 when set — both checked). */
    carryCapMinor: bigint('carry_cap_minor', { mode: 'number' }),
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
    check('budgets_amount_minor_positive_check', sql`${t.amountMinor} > 0`),
    // BUD-01 period knobs: the opening carry is never negative, a cap is
    // positive when present, and carry settings appear on rollover rows
    // only ("rollover, or opening 0 and no cap").
    check(
      'budgets_opening_carry_minor_nonnegative_check',
      sql`${t.openingCarryMinor} >= 0`,
    ),
    check(
      'budgets_carry_cap_minor_positive_check',
      sql`${t.carryCapMinor} is null or ${t.carryCapMinor} > 0`,
    ),
    check(
      'budgets_carry_only_on_rollover_check',
      sql`(${t.periodKind} = 'rollover') or (${t.openingCarryMinor} = 0 and ${t.carryCapMinor} is null)`,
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
