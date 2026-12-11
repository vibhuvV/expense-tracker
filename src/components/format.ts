/**
 * Display-only text formatting for calendar days, timestamps and months
 * (client side). Pure string/integer work plus Temporal parsing of ISO
 * strings — no `Date` objects, no instant→day conversion: every "today"
 * still comes from the server via a route loader (src/lib/dates.ts).
 */

/** Mirrors the users.time_zone column default (ADR-0003 appendix): the only
 * zone in use until the Phase 4 settings page lets users change it. */
export const USER_TIME_ZONE = 'Asia/Kolkata'

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/** Temporal.PlainDate week: 1 = Monday … 7 = Sunday. */
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** '2026-12-11' → '11 Dec 2026'. */
export function formatDay(date: string): string {
  const day = Temporal.PlainDate.from(date)
  return `${day.day} ${MONTHS_SHORT[day.month - 1]} ${day.year}`
}

/**
 * A day-list heading: 'Today' / 'Yesterday' relative to the server-provided
 * `today`, otherwise 'Fri, 11 Dec 2026'.
 */
export function formatDayHeading(date: string, today: string): string {
  if (date === today) return 'Today'
  if (date === addDaysLocal(today, -1)) return 'Yesterday'
  const day = Temporal.PlainDate.from(date)
  return `${WEEKDAYS[day.dayOfWeek - 1]}, ${day.day} ${MONTHS_SHORT[day.month - 1]} ${day.year}`
}

/** Local wrapper so this module needs no second import for one call site. */
function addDaysLocal(date: string, days: number): string {
  return Temporal.PlainDate.from(date).add({ days }).toString()
}

/** An instant ('2026-12-11T09:30:00.000Z') → '11 Dec 2026, 14:05' in `timeZone`. */
export function formatTimestamp(iso: string, timeZone: string): string {
  const zoned = Temporal.Instant.from(iso).toZonedDateTimeISO(timeZone)
  return `${zoned.day} ${MONTHS_SHORT[zoned.month - 1]} ${zoned.year}, ${pad2(zoned.hour)}:${pad2(zoned.minute)}`
}

/** '2026-12' → 'December 2026'. */
export function formatMonthHeading(month: string): string {
  const index = Number(month.slice(5, 7)) - 1
  return `${MONTHS_LONG[index]} ${month.slice(0, 4)}`
}

/** The 'YYYY-MM' month a 'YYYY-MM-DD' day belongs to. */
export function monthOf(date: string): string {
  return date.slice(0, 7)
}
