/**
 * The recurring feature's shared vocabulary (task 4.4, architect finding 4):
 * ONE tuple constant per enum, from which the Drizzle pgEnums
 * (src/db/schema/recurring.ts), the Zod contracts (schema.ts) and the pure
 * engine (engine/schedule.ts) ALL derive their types.
 *
 * This module imports NOTHING, so the engine stays dependency-free and
 * importing it from the client-safe schema.ts cannot drag server code into
 * the browser bundle. Type equality against these tuples is enforced by
 * tests/unit/recurring/contracts.test.ts.
 */

/** Scheduling cadence of a rule (AC5.1). */
export const RECURRING_FREQUENCIES = [
  'weekly',
  'monthly',
  'quarterly',
  'yearly',
] as const
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number]

/** Lifecycle of a rule (AC5.5): cancel is terminal, pause is reversible. */
export const RECURRING_STATUSES = ['active', 'paused', 'cancelled'] as const
export type RecurringStatus = (typeof RECURRING_STATUSES)[number]

/** What a rule posts: mirrors the transaction/category kind (AC5.1). */
export const RECURRING_KINDS = ['expense', 'income'] as const
export type RecurringKind = (typeof RECURRING_KINDS)[number]
