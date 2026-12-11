/**
 * Pure recurring schedule engine (task 4.1, Architecture §6, ADR-0006/0007).
 *
 * Contract: ISO `YYYY-MM-DD` strings in, ISO strings out. No I/O, no
 * framework imports, no `src/db` imports, no JS `Date` — `today` always
 * arrives as a parameter. `Temporal.PlainDate` (native in Node 26) is used
 * internally; its default `constrain` overflow gives the month-end clamping
 * the product needs WITHOUT drifting the phase, because every step is added
 * to the ANCHOR, never chained from a clamped intermediate:
 *   31 Jan + 1M = 28 Feb, + 2M = 31 Mar; 29 Feb yearly = 28 Feb in common
 *   years and 29 Feb in leap years (Temporal implements the Gregorian rule,
 *   so 2100 is a common year).
 *
 * `Temporal.PlainDate.from` is a strict parser: it throws a RangeError on a
 * malformed string ('2026-1-5') or an impossible day ('2026-02-30'), so the
 * functions below reject invalid input deterministically instead of
 * inventing a nearby date. Inputs are never mutated; output is fully
 * determined by the arguments.
 *
 * NOTE: unlike `src/lib/dates.ts` this module intentionally avoids the
 * string-arithmetic helpers so it stays a pure Temporal core that is
 * never imported by client code (feature `schema.ts` re-exports the types
 * instead — server-side only).
 *
 * The enum unions derive from ../contracts (task 4.4, architect finding 4):
 * one tuple per enum, shared with the pgEnums and the Zod schemas,
 * type-equality-tested in tests/unit/recurring/contracts.test.ts.
 */
import type { RecurringFrequency, RecurringStatus } from '../contracts'

export type { RecurringFrequency, RecurringStatus }

/** The scheduling core of a rule: the frequency and its anchor date. */
export interface Schedule {
  frequency: RecurringFrequency
  /** The anchor (rules.start_date): occurrence k is anchor + k periods. */
  startDate: string
}

/** The window fields of a rule that `dueDatesForRule` needs. */
export interface RuleWindow {
  status: RecurringStatus
  /** Schedule anchor (rules.start_date). */
  startDate: string
  /** Inclusive last due date, or null for "no end". */
  endDate: string | null
  /** First date that may be generated (rules.generate_from_date). */
  generateFromDate: string
  frequency: RecurringFrequency
}

/** Months per occurrence for the month-based frequencies. */
const MONTHS_PER_OCCURRENCE: Record<
  Exclude<RecurringFrequency, 'weekly'>,
  number
> = { monthly: 1, quarterly: 3, yearly: 12 }

/** Days per occurrence for weekly rules. */
const WEEK_DAYS = 7

/**
 * How far past `onOrAfter` `nextOccurrence` searches before giving up
 * (documented bound). Unreachable for real calendar input — the next
 * occurrence is always within one period (≤ 1 year) of the query date —
 * but it keeps the scan total and bounded by construction.
 */
const NEXT_OCCURRENCE_HORIZON_YEARS = 3

/** Parses a strict ISO day; throws RangeError on any malformed input. */
function parseDay(iso: string): Temporal.PlainDate {
  return Temporal.PlainDate.from(iso)
}

/** The k-th occurrence: anchor + k periods, clamped against the anchor. */
function occurrenceAt(
  anchor: Temporal.PlainDate,
  k: number,
  frequency: RecurringFrequency,
): Temporal.PlainDate {
  if (frequency === 'weekly') return anchor.add({ days: WEEK_DAYS * k })
  return anchor.add({
    months: MONTHS_PER_OCCURRENCE[frequency] * k,
  })
}

/**
 * Every due date of `schedule` in the INCLUSIVE range
 * `[fromDate, toDate]`, ascending. Returns [] when fromDate > toDate or
 * when the range lies entirely before the anchor.
 */
export function occurrencesBetween(
  schedule: Schedule,
  fromDate: string,
  toDate: string,
): string[] {
  const from = parseDay(fromDate)
  const to = parseDay(toDate)
  if (Temporal.PlainDate.compare(from, to) > 0) return []

  const anchor = parseDay(schedule.startDate)
  const { frequency } = schedule

  // Closed-form first candidate k (never an unbounded walk):
  // - monthly+ : the year-month of occurrence k is exactly anchor's year-month
  //   + k·months (constrain never moves the month), so the smallest k with a
  //   chance to reach `from` is the ceiling of the year-month distance.
  // - weekly : anchor + 7k ≥ from ⟺ k ≥ ⌈(from − anchor) / 7⌉ in days.
  let k: number
  if (frequency === 'weekly') {
    const dayDiff = from.since(anchor, { largestUnit: 'day' }).days
    k = Math.max(0, Math.ceil(dayDiff / WEEK_DAYS))
  } else {
    const monthsOf = (date: Temporal.PlainDate): number =>
      date.year * 12 + date.month
    const monthDiff = monthsOf(from) - monthsOf(anchor)
    k = Math.max(0, Math.ceil(monthDiff / MONTHS_PER_OCCURRENCE[frequency]))
  }

  // Skip candidates still before `from` (at most one extra step: the next
  // candidate's year-month is strictly past `from`'s).
  let current = occurrenceAt(anchor, k, frequency)
  while (Temporal.PlainDate.compare(current, from) < 0) {
    k += 1
    current = occurrenceAt(anchor, k, frequency)
  }

  const dates: string[] = []
  while (Temporal.PlainDate.compare(current, to) <= 0) {
    dates.push(current.toString())
    k += 1
    current = occurrenceAt(anchor, k, frequency)
  }
  return dates
}

/**
 * First due date on or after `onOrAfter`, or null if none exists within the
 * documented horizon (NEXT_OCCURRENCE_HORIZON_YEARS past the query date).
 * A future anchor is returned as-is, so the horizon can never hide a
 * schedule that simply has not started yet.
 */
export function nextOccurrence(
  schedule: Schedule,
  onOrAfter: string,
): string | null {
  const on = parseDay(onOrAfter)
  const anchor = parseDay(schedule.startDate)
  if (Temporal.PlainDate.compare(anchor, on) >= 0) return schedule.startDate

  const horizon = on.add({ years: NEXT_OCCURRENCE_HORIZON_YEARS }).toString()
  const [first] = occurrencesBetween(schedule, onOrAfter, horizon)
  return first ?? null
}

/**
 * The due dates a rule should have materialised as of `today` (an ISO day
 * computed by the caller in the user's time zone — this module never
 * derives "today" itself). Nothing unless the rule is active; the horizon
 * is `min(today, endDate)` with endDate inclusive; the range starts at
 * `generateFromDate`, so a created or resumed rule never backfills.
 */
export function dueDatesForRule(rule: RuleWindow, today: string): string[] {
  if (rule.status !== 'active') return []
  const horizon =
    rule.endDate !== null && rule.endDate < today ? rule.endDate : today
  return occurrencesBetween(
    { frequency: rule.frequency, startDate: rule.startDate },
    rule.generateFromDate,
    horizon,
  )
}
