/**
 * Calendar-day foundations (ADR-0006). Day columns are ISO `YYYY-MM-DD`
 * strings; the ONLY place an instant becomes a calendar day is
 * `todayIn(timeZone, now)` — computed on the SERVER in the user's time zone
 * through native Temporal (Node 26). Division of labour (owner decision:
 * packages over hand-rolled logic):
 *
 * - **date-fns owns the calendar arithmetic** (addDays/addMonths, month
 *   lengths, leap years, day counts). Its month-end clamping matches
 *   Temporal's `constrain` semantics: 31 Jan + 1M = 28 Feb, and additions
 *   are anchored to the date passed in (+2 → 31 Mar), so recurrence phases
 *   do not drift.
 * - **Temporal owns the zoned conversion** (`todayIn`) — date-fns cannot do
 *   time-zone-aware instant→day conversion, and this is the app's single
 *   conversion invariant.
 * - **The ISO string is the public boundary**: every function here takes
 *   and returns `YYYY-MM-DD` strings. date-fns `Date` objects NEVER leak
 *   through the public API, so these helpers stay importable by client
 *   components (browsers cannot be assumed to ship Temporal — the Phase 3
 *   error boundary was exactly such a crash).
 *
 * The four ADR-0006 hard rules observed below:
 * 1. No `Date` leaks — string in, string out, everywhere public.
 * 2. `Date`s are only ever constructed COMPONENT-WISE from parsed parts
 *    (`new Date(2000, m-1, d)` + `setFullYear`, local midnight) — never
 *    `parseISO`/`new Date('2026-12-11')`, whose UTC-midnight parsing
 *    shifts dates by a day west of UTC. The year-2000 template plus
 *    `setFullYear` also dodges the two-digit-year trap (`new Date(1, 0, 1)`
 *    is 1901, not year 1).
 * 3. `todayIn` stays on Temporal exactly as it was.
 * 4. Never `.toISOString()`/`getTime()` for calendar-day text or ordering —
 *    strings are formatted with an explicit `yyyy-MM-dd` pattern, and day
 *    counts use `differenceInCalendarDays` (DST-safe: both endpoints are
 *    local midnights, and its rounding absorbs historical zone-offset
 *    deltas like Asia/Calcutta's 1906 LMT→IST change).
 *
 * Pure functions only — services may call these under Vitest's plain node
 * project, and the shared Zod contracts may import `isIsoDate` without
 * dragging anything server-only into the client bundle.
 */
import {
  addDays as fnsAddDays,
  addMonths as fnsAddMonths,
  differenceInCalendarDays,
  format,
  getDaysInMonth as fnsGetDaysInMonth,
} from 'date-fns'

/** The users.time_zone column default (ADR-0003 appendix): the only zone in
 * use until the Phase 4 settings page lets users change it. */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata'

/** 'YYYY-MM-DD' with real calendar validation (2026-02-30 is rejected). */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 'YYYY-MM' for month parameters. */
const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/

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
  return `${String(day.year).padStart(4, '0')}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`
}

/**
 * The only internal `Date` construction (rule 2): a LOCAL-midnight date
 * built component-wise from parsed parts. The year-2000 template plus
 * `setFullYear` keeps years < 100 literal (the `Date` constructor maps
 * 0–99 onto 1900–1999).
 */
function toLocalDay(date: string): Date {
  const { year, month, day } = parseIso(date)
  const local = new Date(2000, month - 1, day)
  local.setFullYear(year)
  return local
}

/** The only internal `Date`→string step (rule 4): an explicit pattern. */
function fromLocalDay(date: Date): string {
  return format(date, 'yyyy-MM-dd')
}

/** Year 1, Jan 1 — the proleptic-Gregorian day-count epoch. */
const EPOCH_DAY = (() => {
  const epoch = new Date(2000, 0, 1)
  epoch.setFullYear(1)
  return epoch
})()

/**
 * Adds `months` to an ISO date (negative supported), clamping the day the
 * way Temporal's `constrain` does — date-fns `addMonths` is anchored to the
 * date passed in, so 2026-01-31 +1 → 2026-02-28 and +2 → 2026-03-31.
 */
export function addMonths(date: string, months: number): string {
  return fromLocalDay(fnsAddMonths(toLocalDay(date), months))
}

/** Adds `days` to an ISO date (negative supported). */
export function addDays(date: string, days: number): string {
  return fromLocalDay(fnsAddDays(toLocalDay(date), days))
}

/**
 * Type guard for a REAL calendar day: correct shape (zero-padded
 * `YYYY-MM-DD`, nothing else — no timestamps) and an existing day, so
 * 2026-02-30 cannot sneak through. Month range is checked before the
 * length lookup: a component-wise Feb of "month 13" would roll over.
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

function daysInMonth(year: number, month: number): number {
  // Leap-aware inside date-fns (Feb 29 in leap years, 1900/2100 excluded).
  const probe = new Date(2000, month - 1, 1)
  probe.setFullYear(year)
  return fnsGetDaysInMonth(probe)
}

/**
 * Days since 0001-01-01 (proleptic Gregorian — a Monday). Both endpoints
 * are local midnights, so `differenceInCalendarDays`' rounding makes the
 * count immune to historical zone-offset changes (DST rules cannot shift a
 * whole-day difference by 12h or more).
 */
export function dayNumberOf(date: string): number {
  return differenceInCalendarDays(toLocalDay(date), EPOCH_DAY)
}

/** Inverse of `dayNumberOf` — returns a zero-padded ISO string. */
export function dateFromDayNumber(count: number): string {
  return fromLocalDay(fnsAddDays(EPOCH_DAY, count))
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
  const first = toLocalDay(`${month}-01`)
  const end = fromLocalDay(fnsAddMonths(first, 1))
  return { start: `${month}-01`, endExclusive: end }
}

/**
 * Shifts a `YYYY-MM` month by whole months (negative supported), crossing
 * year ends (2026-01 −1 → 2025-12). Built on monthRange + addMonths so the
 * format validation and calendar arithmetic stay in exactly one place.
 */
export function shiftMonth(month: string, months: number): string {
  return addMonths(monthRange(month).start, months).slice(0, 7)
}
