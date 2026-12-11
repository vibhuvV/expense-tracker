/**
 * Calendar-day foundations (ADR-0006). Day columns are ISO `YYYY-MM-DD`
 * strings; the ONLY place an instant becomes a calendar day is
 * `todayIn(timeZone, now)` — computed on the server in the user's time zone
 * through native Temporal (Node 26; no date library, no polyfill).
 *
 * Month-end arithmetic uses Temporal's default `constrain` overflow, so
 * 31 Jan + 1 month = 28 Feb while the phase never drifts: addMonths always
 * adds relative to the ANCHOR passed in (anchor + 2 months = 31 Mar).
 *
 * Pure functions only — services may call these under Vitest's plain node
 * project, and the shared Zod contracts may import `isIsoDate` without
 * dragging anything server-only into the client bundle.
 */

/** 'YYYY-MM-DD' with real calendar validation (2026-02-30 is rejected). */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 'YYYY-MM' for month parameters. */
const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

/**
 * The calendar day of `now` (an instant) in `timeZone`. This is the single
 * instant→day conversion in the app (Architecture §5); invalid zone names
 * throw a Temporal RangeError, which callers surface as a 500.
 */
export function todayIn(timeZone: string, now: Date): string {
  const zoned = Temporal.Instant.fromEpochMilliseconds(
    now.getTime(),
  ).toZonedDateTimeISO(timeZone)
  const day = zoned.toPlainDate()
  return `${pad(day.year, 4)}-${pad(day.month)}-${pad(day.day)}`
}

/**
 * Half-open calendar range for a `YYYY-MM` month: `[start, endExclusive)`,
 * exactly the shape SQL range filters need (`date >= start AND date < end`).
 * Crosses year ends (2025-12 → end 2026-01-01). Throws on malformed months.
 */
export function monthRange(month: string): {
  start: string
  endExclusive: string
} {
  if (!MONTH_PATTERN.test(month)) {
    throw new RangeError(
      `month must be "YYYY-MM", got: ${JSON.stringify(month)}`,
    )
  }
  const start = Temporal.PlainDate.from(`${month}-01`)
  const endExclusive = start.add({ months: 1 })
  return { start: start.toString(), endExclusive: endExclusive.toString() }
}

/**
 * Adds `months` to an ISO date (negative supported), clamping the day with
 * Temporal's default `constrain`: 2026-01-31 +1 → 2026-02-28, and +2 →
 * 2026-03-31 because the addition is anchored to the date passed in.
 */
export function addMonths(date: string, months: number): string {
  return Temporal.PlainDate.from(date).add({ months }).toString()
}

/** Adds `days` to an ISO date (negative supported). */
export function addDays(date: string, days: number): string {
  return Temporal.PlainDate.from(date).add({ days }).toString()
}

/**
 * Type guard for a REAL calendar day: correct shape (zero-padded
 * `YYYY-MM-DD`, nothing else — no timestamps) and an existing day, checked
 * with `overflow: 'reject'` so 2026-02-30 cannot sneak through.
 */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return false
  try {
    Temporal.PlainDate.from(value, { overflow: 'reject' })
    return true
  } catch {
    return false
  }
}
