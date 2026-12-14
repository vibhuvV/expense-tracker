/**
 * Display-only text formatting for calendar days, timestamps and months
 * (client side). Pure string/integer work — no `Date` objects for days, no
 * Temporal (browsers cannot be assumed to ship it; that assumption caused
 * the Phase 3 error boundary), no instant→day conversion: every "today"
 * still comes from the server via a route loader. Days render in the
 * user's chosen style from the DATE_FORMATS tuple (see formatDay) — the
 * composition stays byte-identical server/client, so no Intl for days.
 * Timestamps are rendered through `Intl.DateTimeFormat` with an explicit
 * time zone, which every runtime supports.
 */

/** Re-exported from src/lib/dates.ts for existing import sites. */
import { addDays, dayNumberOf } from '../lib/dates'

import {
  DEFAULT_DATE_FORMAT,
  type DateFormat,
} from '../features/auth/contracts'

export { DEFAULT_TIME_ZONE as USER_TIME_ZONE } from '../lib/dates'

/**
 * The day-display styles (the DATE_FORMATS tuple, owner feature). One
 * formatter per style, all pure string composition — NO Intl for days, so
 * the server and the browser render byte-identical text. `DD_MMM_YYYY`
 * (the default) is the historical output, unchanged: it drops leading
 * zeros ('2 Jan 2026'), while the numeric styles keep the ISO padding
 * ('02/01/2026').
 */
const DAY_FORMATTERS: Record<
  DateFormat,
  (parts: { year: string; month: string; day: string }) => string
> = {
  DD_MMM_YYYY: ({ year, month, day }) =>
    `${Number(day)} ${MONTHS_SHORT[Number(month) - 1]} ${year}`,
  'DD/MM/YYYY': ({ year, month, day }) => `${day}/${month}/${year}`,
  'MM/DD/YYYY': ({ year, month, day }) => `${month}/${day}/${year}`,
  'YYYY-MM-DD': ({ year, month, day }) => `${year}-${month}-${day}`,
}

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

/**
 * A day in the user's chosen display style (owner feature). The style
 * defaults to the app default, so existing call sites render byte-for-byte
 * what they always did. Parts are zero-padded exactly as the ISO string
 * carries them (day keeps its leading zero in numeric styles: 02/06/2026).
 */
export function formatDay(
  date: string,
  style: DateFormat = DEFAULT_DATE_FORMAT,
): string {
  const parts = {
    year: date.slice(0, 4),
    month: date.slice(5, 7),
    day: date.slice(8, 10),
  }
  return DAY_FORMATTERS[style](parts)
}

/**
 * A day-list heading: 'Today' / 'Yesterday' relative to the server-provided
 * `today`, otherwise 'Fri, 11 Dec 2026' (or the chosen style after the
 * weekday prefix, which is style-independent).
 */
export function formatDayHeading(
  date: string,
  today: string,
  style: DateFormat = DEFAULT_DATE_FORMAT,
): string {
  if (date === today) return 'Today'
  if (date === addDays(today, -1)) return 'Yesterday'
  // 0001-01-01 (proleptic Gregorian) was a Monday, so the day number mod 7
  // gives the ISO weekday directly (1 = Monday) — no Date/Temporal needed.
  const isoWeekday = dayNumberOf(date) % 7
  return `${WEEKDAYS[isoWeekday]}, ${formatDay(date, style)}`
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

/** '2026-12' → 'Dec 2026' — the short label chart axes and tables use. */
export function formatMonthShort(month: string): string {
  const index = Number(month.slice(5, 7)) - 1
  return `${MONTHS_SHORT[index]} ${month.slice(0, 4)}`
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
