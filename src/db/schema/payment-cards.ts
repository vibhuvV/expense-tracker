import { sql } from 'drizzle-orm'
import {
  bigint,
  char,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  type PgColumn,
} from 'drizzle-orm/pg-core'

import { users } from './auth'
import { MAX_AMOUNT_MINOR } from '../../lib/money'

function cardLabel(column: PgColumn) {
  return sql`char_length(${column}) between 1 and 60
    and ${column} !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
    and ${column} !~* '(^|[^[:alnum:]_])(pin|cvv2?|cvc2?|password|passcode|otp)([^[:alnum:]_]|$)'`
}

// Count digits across separators so a formatted card number also fails.
function atMostFourDigits(column: PgColumn) {
  return sql`char_length(regexp_replace(${column} collate "pg_unicode_fast", '[^[:digit:]]', '', 'g')) <= 4`
}

// Drizzle Kit needs a literal in CHECK constraints, not a bind parameter.
const maxMinor = sql.raw(String(MAX_AMOUNT_MINOR))

export const paymentCards = pgTable(
  'payment_cards',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    issuer: text('issuer'),
    nickname: text('nickname'),
    lastFour: text('last_four'),
    openingDate: date('opening_date', { mode: 'string' }).notNull(),
    /** Owed before opening-day activity. A negative amount is a credit. */
    openingAmountMinor: bigint('opening_amount_minor', {
      mode: 'number',
    }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    creditLimitMinor: bigint('credit_limit_minor', { mode: 'number' }),
    statementDay: integer('statement_day'),
    dueDay: integer('due_day'),
    revision: integer('revision').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('payment_cards_id_user_id_unique').on(t.id, t.userId),
    index('payment_cards_user_archived_idx').on(t.userId, t.archivedAt),
    check(
      'payment_cards_name_check',
      sql`${cardLabel(t.name)} and ${atMostFourDigits(t.name)}`,
    ),
    check(
      'payment_cards_issuer_check',
      sql`${cardLabel(t.issuer)} and ${t.issuer} collate "pg_unicode_fast" !~ '[[:digit:]]'`,
    ),
    check(
      'payment_cards_nickname_check',
      sql`${cardLabel(t.nickname)} and ${atMostFourDigits(t.nickname)}`,
    ),
    check('payment_cards_last_four_check', sql`${t.lastFour} ~ '^[0-9]{4}$'`),
    check(
      'payment_cards_opening_date_check',
      sql`${t.openingDate} between '0001-01-01' and '9999-12-31'`,
    ),
    check(
      'payment_cards_opening_amount_minor_check',
      sql`${t.openingAmountMinor} between -${maxMinor} and ${maxMinor}`,
    ),
    check('payment_cards_currency_check', sql`${t.currency} = 'INR'`),
    check(
      'payment_cards_credit_limit_minor_check',
      sql`${t.creditLimitMinor} between 1 and ${maxMinor}`,
    ),
    check(
      'payment_cards_statement_day_check',
      sql`${t.statementDay} between 1 and 31`,
    ),
    check('payment_cards_due_day_check', sql`${t.dueDay} between 1 and 31`),
    check('payment_cards_revision_check', sql`${t.revision} > 0`),
  ],
)
