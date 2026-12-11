/**
 * Calendar-day foundations (ADR-0006). Day columns are ISO `YYYY-MM-DD`
 * strings; the ONLY place an instant becomes a calendar day is
 * `todayIn(timeZone, now)` — computed on the SERVER in the user's time zone
 * through native Temporal (Node 26; no date library, no polyfill).
 *
 * Everything else here is pure STRING/INTEGER arithmetic on ISO day and
 * month strings, with no Temporal and no `Date`: these helpers are imported
 * by client components too, and browsers cannot be assumed to ship Temporal
 * (the Phase 3 error boundary was exactly such a crash). Month-end clamping
 * matches Temporal's `constrain` semantics: 31 Jan + 1 month = 28 Feb, and
 * additions are anchored to the date passed in (+2 → 31 Mar).
 *
 * Pure functions only — services may call these under Vitest's plain node
 * project, and the shared Zod contracts may import `isIsoDate` without
 * dragging anything server-only into the client bundle.
 */

/** The users.time_zone column default (ADR-0003 appendix): the only zone in
 * use until the Phase 4 settings page lets users change it. */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata'

/** 'YYYY-MM-DD' with real calendar validation (2026-02-30 is rejected). */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 'YYYY-MM' for month parameters. */
const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29
  return MONTH_LENGTHS[month - 1] as number
}

interface Civil {
  year: number
  month: number
  day: number
}

/** Parses a zero-padded 'YYYY-MM-DD' string into its parts. */
function parseIso(date: string): Civil {
  if (!ISO_DATE_PATTERN.test(date)) {
    throw new RangeError(
      `date must be "YYYY-MM-DD", got: ${JSON.stringify(date)}`,
    )
  }
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  }
}

/**
 * The calendar day of `now` (an instant) in `timeZone`. This is the single
 * instant→day conversion in the app (Architecture §5) and runs ONLY on the
 * server; invalid zone names throw a Temporal RangeError, which callers
 * surface as a 500.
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
  const year = Number(month.slice(0, 4))
  const monthIndex = Number(month.slice(5, 7))
  const end =
    monthIndex === 12
      ? `${pad(year + 1, 4)}-01-01`
      : `${pad(year, 4)}-${pad(monthIndex + 1)}-01`
  return { start: `${month}-01`, endExclusive: end }
}

/**
 * Adds `months` to an ISO date (negative supported), clamping the day the
 * way Temporal's `constrain` does: 2026-01-31 +1 → 2026-02-28, and +2 →
 * 2026-03-31 because the addition is anchored to the date passed in.
 */
export function addMonths(date: string, months: number): string {
  const { year, month, day } = parseIso(date)
  const total = year * 12 + (month - 1) + months
  const nextYear = Math.floor(total / 12)
  const nextMonth = total - nextYear * 12 + 1
  const nextDay = Math.min(day, daysInMonth(nextYear, nextMonth))
  return `${pad(nextYear, 4)}-${pad(nextMonth)}-${pad(nextDay)}`
}

/** Adds `days` to an ISO date (negative supported). */
export function addDays(date: string, days: number): string {
  return dateFromDayNumber(dayNumberOf(date) + days)
}

/**
 * Type guard for a REAL calendar day: correct shape (zero-padded
 * `YYYY-MM-DD`, nothing else — no timestamps) and an existing day, so
 * 2026-02-30 cannot sneak through.
 */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
  )
}

/**
 * Days since 0001-01-01 (proleptic Gregorian — a Monday). The linear year
 * walk is deliberately simple and obviously correct: years in this app are
 * four digits, so the loops cost microseconds and there is no clever
 * calendar formula to get wrong.
 */
export function dayNumberOf(date: string): number {
  const { year, month, day } = parseIso(date)
  let count = day - 1
  for (let y = 1; y < year; y++) count += isLeapYear(y) ? 366 : 365
  for (let m = 1; m < month; m++) count += daysInMonth(year, m)
  return count
}

/** Inverse of `dayNumberOf` — returns a zero-padded ISO string. */
export function dateFromDayNumber(count: number): string {
  let remaining = count
  let year = 1
  while (remaining >= (isLeapYear(year) ? 366 : 365)) {
    remaining -= isLeapYear(year) ? 366 : 365
    year++
  }
  let month = 1
  while (remaining >= daysInMonth(year, month)) {
    remaining -= daysInMonth(year, month)
    month++
  }
  return `${pad(year, 4)}-${pad(month)}-${pad(remaining + 1)}`
}
