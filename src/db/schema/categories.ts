/**
 * Categories (Architecture §4, ADR-0009 appendix). Every user starts with the
 * 18 seed rows from src/features/categories/defaults.ts (AC1.9, AC2.1); seeds
 * are normal rows flagged is_seed so they behave exactly like user-created
 * categories (AC2.6).
 *
 * Ownership per ADR-0004: user_id not null → users(id) on delete cascade and
 * unique (id, user_id) so child tables can later reference
 * (category_id, user_id) composites. The (id, user_id) uniqueness is a
 * TABLE CONSTRAINT (not a bare unique index): PostgreSQL can only target a
 * unique constraint with a composite foreign key (Phase 3 transactions).
 *
 * Uniqueness (AC2.2) is case-insensitive per (user, kind): a unique index on
 * lower(name) with user_id and kind. The service pre-checks for a friendly
 * message; this index is the invariant that also wins the write race.
 */
import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { users } from './auth'

export const categoryKindEnum = pgEnum('category_kind', ['expense', 'income'])

export const categories = pgTable(
  'categories',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: categoryKindEnum('kind').notNull(),
    /** Lucide icon name string (kebab-case), e.g. "utensils" (ADR-0009). */
    icon: text('icon').notNull(),
    /** 6-digit hex colour, `#rrggbb`; enforced by the check constraint. */
    color: text('color').notNull(),
    isArchived: boolean('is_archived').notNull().default(false),
    /** Fixed-cost flag used by insights (AC2.7); seeds set it for Rent/Utilities/Subscriptions. */
    isFixed: boolean('is_fixed').notNull().default(false),
    isInvestment: boolean('is_investment').notNull().default(false),
    isSeed: boolean('is_seed').notNull().default(false),
    /** Display order within its kind; seed list position, user data on reorder (Phase 2). */
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('categories_id_user_id_unique').on(t.id, t.userId),
    uniqueIndex('categories_user_kind_lower_name_unique').on(
      t.userId,
      t.kind,
      sql`lower(${t.name})`,
    ),
    check(
      'categories_investment_expense_check',
      sql`not ${t.isInvestment} or ${t.kind} = 'expense'`,
    ),
    check('categories_color_hex_check', sql`${t.color} ~ '^#[0-9a-fA-F]{6}$'`),
  ],
)
