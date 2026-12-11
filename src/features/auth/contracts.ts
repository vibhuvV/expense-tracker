/**
 * The auth feature's shared vocabulary (same pattern as
 * ../recurring/contracts.ts): ONE tuple from which the Drizzle column
 * default (src/db/schema/auth.ts), the Zod contracts (server/schema.ts) and
 * the Settings select all derive. This module imports NOTHING, so the
 * client-safe schema and UI components can share the exact same union
 * without dragging server code into the browser bundle.
 */

/** Display formats the Settings page offers for calendar days (owner pick). */
export const DATE_FORMATS = [
  'DD_MMM_YYYY',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'YYYY-MM-DD',
] as const
export type DateFormat = (typeof DATE_FORMATS)[number]

/** The users.date_format column default (AC1.9 style: server-side default). */
export const DEFAULT_DATE_FORMAT: DateFormat = 'DD_MMM_YYYY'
