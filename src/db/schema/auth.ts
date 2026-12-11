/**
 * Better Auth tables (ADR-0003, appendix — the verified column contract).
 *
 * Drizzle owns the migration; Better Auth owns the writes. The adapter
 * resolves tables by their export key and columns by their property names,
 * so the JS keys ARE Better Auth's field names (camelCase) while the SQL
 * names stay snake_case in the column arguments. Export keys are the plural
 * model names (`usePlural: true`): users, sessions, accounts, verifications,
 * rateLimits.
 *
 * The `users` extras (default_currency, time_zone, date_format,
 * last_recurring_run_on) are declared in src/server/auth.ts as
 * user.additionalFields with `input: false`: Better Auth never accepts them
 * from client input and the database defaults below are authoritative. The
 * run stamp is written only by the recurring materialiser's repository
 * (Phase 4).
 *
 * UUID generation stays application-side: Better Auth is configured with
 * `advanced.database.generateId: () => crypto.randomUUID()` (the function
 * form — the `"uuid"` shorthand means "Postgres generates", which the pg
 * Drizzle adapter does not honour for these tables), so ids are plain
 * `text` primary keys.
 */
import {
  bigint,
  boolean,
  char,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { DEFAULT_DATE_FORMAT } from '../../features/auth/contracts'

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Ours (ADR-0003 appendix + Architecture §5): defaults set here are the
    // single source until the user changes them (AC1.9).
    defaultCurrency: char('default_currency', { length: 3 })
      .notNull()
      .default('INR'),
    timeZone: text('time_zone').notNull().default('Asia/Kolkata'),
    /** Display format for calendar days; the allowed values are the
     * DATE_FORMATS tuple (src/features/auth/contracts.ts), validated at the
     * boundary — the column stays free text like time_zone (no DB check). */
    dateFormat: text('date_format').notNull().default(DEFAULT_DATE_FORMAT),
    /** Last day the recurring engine materialised for this user; ISO YYYY-MM-DD. */
    lastRecurringRunOn: date('last_recurring_run_on', { mode: 'string' }),
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)],
)

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('sessions_token_unique').on(t.token),
    index('sessions_user_id_idx').on(t.userId),
  ],
)

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', {
      withTimezone: true,
    }),
    scope: text('scope'),
    idToken: text('id_token'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('accounts_user_id_idx').on(t.userId)],
)

export const verifications = pgTable('verifications', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
})

/**
 * Present because rate limiting runs with `storage: "database"` in production
 * (ADR-0003). Epoch milliseconds as bigint (ADR-0005 money rule analog: parsed
 * to `number` at the driver boundary in src/db/client.ts).
 */
export const rateLimits = pgTable(
  'rate_limits',
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    count: integer('count').notNull(),
    /** Epoch milliseconds; `mode: 'number'` keeps it a JS `number` (never bigint). */
    lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
  },
  (t) => [uniqueIndex('rate_limits_key_unique').on(t.key)],
)
