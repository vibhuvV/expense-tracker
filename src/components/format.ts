/**
 * Display-only text formatting for calendar days, timestamps and months
 * (client side). Pure string/integer work — no `Date` objects, no Temporal
 * (browsers cannot be assumed to ship it; that assumption caused the Phase 3
 * error boundary), no instant→day conversion: every "today" still comes from
 * the server via a route loader. Timestamps are rendered through
 * `Intl.DateTimeFormat` with an explicit time zone, which every runtime
 * supports.
 */

/** Re-exported from src/lib/dates.ts for existing import sites. */
import { addDays, dayNumberOf } from '../lib/dates'

export { DEFAULT_TIME_ZONE as USER_TIME_ZONE } from '../lib/dates'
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

/** ISO civil week: 1 = Monday … 7 = Sunday (matches Temporal's numbering). */
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

/** Parses a zero-padded 'YYYY-MM-DD' into numbers (no calendar validation —
 * values reaching display helpers have already passed `isIsoDate`). */
function parseDay(date: string): { year: number; month: number; day: number } {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  }
}

/** '2026-12-11' → '11 Dec 2026'. */
export function formatDay(date: string): string {
  const { year, month, day } = parseDay(date)
  return `${day} ${MONTHS_SHORT[month - 1]} ${year}`
}

/**
 * A day-list heading: 'Today' / 'Yesterday' relative to the server-provided
 * `today`, otherwise 'Fri, 11 Dec 2026'.
 */
export function formatDayHeading(date: string, today: string): string {
  if (date === today) return 'Today'
  if (date === addDays(today, -1)) return 'Yesterday'
  // 0001-01-01 (proleptic Gregorian) was a Monday, so the day number mod 7
  // gives the ISO weekday directly (1 = Monday) — no Date/Temporal needed.
  const isoWeekday = dayNumberOf(date) % 7
  const { year, month, day } = parseDay(date)
  return `${WEEKDAYS[isoWeekday]}, ${day} ${MONTHS_SHORT[month - 1]} ${year}`
}

/**
 * An instant ('2026-12-11T09:30:00.000Z') → '11 Dec 2026, 14:05' in
 * `timeZone`, via Intl (every runtime ships the IANA database). Month names
 * come from our own table so the output is byte-identical on server and
 * client (no hydration drift).
 */
export function formatTimestamp(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso))
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ''
  const month = MONTHS_SHORT[Number(get('month')) - 1] ?? ''
  return `${Number(get('day'))} ${month} ${get('year')}, ${get('hour')}:${get('minute')}`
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
