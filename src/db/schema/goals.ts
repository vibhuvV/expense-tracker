/**
 * Savings goals and their entries (Architecture §4, task 6.3,
 * AC11.1–AC11.3). A goal is a MANUAL tracker: `goal_entries` move its
 * progress but NEVER create transactions and never touch net worth — the
 * entries table has no link into transactions at all (AC11.3).
 *
 * `goal_entries.amount_minor` is SIGNED: add-funds rows are positive,
 * withdrawals negative — progress is one SQL SUM. A goal with entries can
 * only be archived, never deleted (AC11.2): the composite FK below is
 * ON DELETE RESTRICT, and the service offers archive only.
 *
 * Ownership per ADR-0004: user_id not null → users(id) on delete cascade,
 * unique (id, user_id) table constraints, and the composite foreign key
 * (goal_id, user_id) → savings_goals(id, user_id) ON DELETE RESTRICT — the
 * database itself makes a cross-user entry impossible.
 *
 * Money per ADR-0005: integer paise beside currency char(3) on the GOAL;
 * entries carry no currency of their own — they are always in the goal's
 * currency, so the per-goal SUM never mixes currencies. Dates per
 * ADR-0006: `date` columns are ISO `YYYY-MM-DD` strings, never JS Date.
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
} from 'drizzle-orm/pg-core'

import { users } from './auth'
// The enum DERIVES from the feature's shared tuple (recurring pattern):
// contracts.ts imports nothing, so the Zod schemas and the pgEnum share the
// exact same union.
import { GOAL_STATUSES } from '../../features/goals/contracts'

export const goalStatusEnum = pgEnum('goal_status', GOAL_STATUSES)

export const savingsGoals = pgTable(
  'savings_goals',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Integer paise (ADR-0005); a plain number in TypeScript. */
    targetMinor: bigint('target_minor', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    /** Optional deadline (ISO `YYYY-MM-DD`); drives required-monthly-saving. */
    targetDate: date('target_date', { mode: 'string' }),
    status: goalStatusEnum('status').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('savings_goals_id_user_id_unique').on(t.id, t.userId),
    check(
      'savings_goals_target_minor_positive_check',
      sql`${t.targetMinor} > 0`,
    ),
    check(
      'savings_goals_name_length_check',
      sql`char_length(${t.name}) <= 40`,
    ),
  ],
)

export const goalEntries = pgTable(
  'goal_entries',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Composite FK below keeps (goal_id, user_id) pairs valid. */
    goalId: text('goal_id').notNull(),
    /** SIGNED: add-funds > 0, withdrawal < 0; zero carries no information. */
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    /** ISO `YYYY-MM-DD` string (ADR-0006) — the day the money moved. */
    date: date('date', { mode: 'string' }).notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('goal_entries_id_user_id_unique').on(t.id, t.userId),
    index('goal_entries_user_goal_idx').on(t.userId, t.goalId),
    check(
      'goal_entries_amount_minor_nonzero_check',
      sql`${t.amountMinor} <> 0`,
    ),
    check(
      'goal_entries_note_length_check',
      sql`char_length(${t.note}) <= 500`,
    ),
    foreignKey({
      name: 'goal_entries_goal_id_user_id_savings_goals_id_user_id_fk',
      columns: [t.goalId, t.userId],
      foreignColumns: [savingsGoals.id, savingsGoals.userId],
    }).onDelete('restrict'),
  ],
)
