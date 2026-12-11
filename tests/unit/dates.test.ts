/**
 * Calendar-day foundations (task 3.2, ADR-0006): "today" in a time zone,
 * month ranges, month-end clamping and ISO-day validation — all pure
 * string-in/string-out. `todayIn` runs on native Temporal (zoned
 * conversion); the calendar arithmetic now runs on date-fns (ADR-0006
 * owner decision), with the original values as the safety net.
 */
import { describe, expect, test } from 'vitest'

import {
  addDays,
  addMonths,
  dateFromDayNumber,
  dayNumberOf,
  isIsoDate,
  monthRange,
  todayIn,
} from '../../src/lib/dates'

describe('todayIn', () => {
  test('computes the calendar day in Asia/Kolkata (UTC+5:30)', () => {
    // 14:00 UTC is 19:30 IST — the same day.
    expect(todayIn('Asia/Kolkata', new Date('2026-06-15T14:00:00Z'))).toBe(
      '2026-06-15',
    )
  })

  test('rolls over at exactly IST midnight', () => {
    // Midnight IST = 18:30 UTC the previous day.
    expect(todayIn('Asia/Kolkata', new Date('2026-06-15T18:29:59Z'))).toBe(
      '2026-06-15',
    )
    expect(todayIn('Asia/Kolkata', new Date('2026-06-15T18:30:00Z'))).toBe(
      '2026-06-16',
    )
  })

  test('rolls over at UTC midnight for UTC', () => {
    expect(todayIn('UTC', new Date('2026-06-15T23:59:59Z'))).toBe('2026-06-15')
    expect(todayIn('UTC', new Date('2026-06-16T00:00:00Z'))).toBe('2026-06-16')
  })

  test('survives the US spring-forward gap (America/New_York)', () => {
    // 2026-03-08: 04:59:59Z is still 23:59:59 EST on Mar 7; 05:00Z is already
    // 00:00 EDT on Mar 8 (the 02:00–03:00 local hour does not exist).
    expect(todayIn('America/New_York', new Date('2026-03-08T04:59:59Z'))).toBe(
      '2026-03-07',
    )
    expect(todayIn('America/New_York', new Date('2026-03-08T05:00:00Z'))).toBe(
      '2026-03-08',
    )
  })

  test('survives the US fall-back repeated hour (America/New_York)', () => {
    // 2026-11-01: 05:59:59Z is 01:59:59 EDT; 06:00:00Z is 01:00:00 EST —
    // both are still Nov 1.
    expect(todayIn('America/New_York', new Date('2026-11-01T05:59:59Z'))).toBe(
      '2026-11-01',
    )
    expect(todayIn('America/New_York', new Date('2026-11-01T06:00:00Z'))).toBe(
      '2026-11-01',
    )
  })

  test.each([
    {
      zone: 'Asia/Kolkata',
      instant: '2025-12-31T18:29:59Z',
      day: '2025-12-31', // one second before IST midnight on New Year's Eve
    },
    {
      zone: 'Asia/Kolkata',
      instant: '2025-12-31T18:30:00Z',
      day: '2026-01-01', // IST midnight rolls straight into the new year
    },
    {
      zone: 'America/New_York',
      instant: '2026-01-01T04:30:00Z',
      day: '2025-12-31', // EST (UTC-5): 23:30 on Dec 31
    },
    {
      zone: 'America/New_York',
      instant: '2026-07-01T03:30:00Z',
      day: '2026-06-30', // EDT (UTC-4): 23:30 on Jun 30 — the offset moved
    },
  ])('todayIn($zone, $instant) is $day', ({ zone, instant, day }) => {
    expect(todayIn(zone, new Date(instant))).toBe(day)
  })
})

describe('monthRange', () => {
  test('returns the half-open calendar range for a month', () => {
    expect(monthRange('2026-06')).toEqual({
      start: '2026-06-01',
      endExclusive: '2026-07-01',
    })
    expect(monthRange('2026-01')).toEqual({
      start: '2026-01-01',
      endExclusive: '2026-02-01',
    })
  })

  test('crosses year ends correctly', () => {
    expect(monthRange('2025-12')).toEqual({
      start: '2025-12-01',
      endExclusive: '2026-01-01',
    })
    expect(monthRange('2026-11')).toEqual({
      start: '2026-11-01',
      endExclusive: '2026-12-01',
    })
  })

  test('rejects malformed months', () => {
    expect(() => monthRange('2026-13')).toThrow()
    expect(() => monthRange('2026-00')).toThrow()
    expect(() => monthRange('2026-1')).toThrow()
    expect(() => monthRange('202606')).toThrow()
    expect(() => monthRange('June')).toThrow()
    expect(() => monthRange('')).toThrow()
  })

  test.each([
    { month: '2024-02', endExclusive: '2024-03-01' }, // leap February
    { month: '2026-02', endExclusive: '2026-03-01' }, // non-leap February
    { month: '2026-04', endExclusive: '2026-05-01' }, // 30-day month
    { month: '2026-12', endExclusive: '2027-01-01' }, // year rollover in the bound
  ])('$month is [$month-01, $endExclusive)', ({ month, endExclusive }) => {
    expect(monthRange(month)).toEqual({ start: `${month}-01`, endExclusive })
  })
})

describe('addMonths', () => {
  test('clamps month ends without drifting the phase', () => {
    // Always relative to the ANCHOR passed in: 31 Jan + 1M = 28 Feb, and the
    // anchor + 2M is 31 Mar (not 28 Mar from a clamped intermediate).
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2026-01-31', 2)).toBe('2026-03-31')
    expect(addMonths('2026-01-31', 3)).toBe('2026-04-30')
    expect(addMonths('2026-01-31', 12)).toBe('2027-01-31')
  })

  test('clamps onto leap-day Feb 29 in leap years only', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(addMonths('2025-01-31', 1)).toBe('2025-02-28')
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28')
    expect(addMonths('2024-02-29', 48)).toBe('2028-02-29')
  })

  test('supports negative months and clamps in reverse', () => {
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
    expect(addMonths('2026-06-15', -6)).toBe('2025-12-15')
    expect(addMonths('2026-01-15', 0)).toBe('2026-01-15')
  })

  test.each([
    { date: '2026-05-31', months: 1, expected: '2026-06-30' }, // onto a 30-day month
    { date: '2026-08-31', months: 1, expected: '2026-09-30' },
    { date: '2026-12-31', months: 2, expected: '2027-02-28' }, // year end + non-leap Feb
    { date: '2026-10-31', months: 1, expected: '2026-11-30' },
  ])(
    'addMonths($date, $months) clamps to $expected',
    ({ date, months, expected }) => {
      expect(addMonths(date, months)).toBe(expected)
    },
  )
})

describe('addDays', () => {
  test('walks month and year boundaries', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31')
    expect(addDays('2026-06-15', 0)).toBe('2026-06-15')
  })

  test('handles leap day', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01')
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
  })
})

describe('isIsoDate', () => {
  test('accepts real YYYY-MM-DD strings', () => {
    expect(isIsoDate('2026-06-15')).toBe(true)
    expect(isIsoDate('2024-02-29')).toBe(true) // leap day
    expect(isIsoDate('0001-01-01')).toBe(true)
  })

  test('rejects impossible calendar days', () => {
    expect(isIsoDate('2026-02-30')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('2026-00-10')).toBe(false)
    expect(isIsoDate('2026-04-31')).toBe(false)
  })

  test('rejects non-ISO shapes and non-strings', () => {
    expect(isIsoDate('2026-6-15')).toBe(false)
    expect(isIsoDate('15-06-2026')).toBe(false)
    expect(isIsoDate('2026-06-15T00:00:00Z')).toBe(false)
    expect(isIsoDate('20260615')).toBe(false)
    expect(isIsoDate('')).toBe(false)
    expect(isIsoDate(undefined)).toBe(false)
    expect(isIsoDate(null)).toBe(false)
    expect(isIsoDate(20_260_615)).toBe(false)
  })
})

describe('dayNumberOf / dateFromDayNumber (previously untested internals)', () => {
  test('counts days since 0001-01-01 proleptic Gregorian (a Monday)', () => {
    expect(dayNumberOf('0001-01-01')).toBe(0)
    expect(dayNumberOf('0001-01-02')).toBe(1)
    expect(dayNumberOf('0002-01-01')).toBe(365) // year 1 is not leap
    expect(dayNumberOf('0005-01-01')).toBe(1461) // 365×4 + 1 leap day (year 4)
    // Hand-computed: years 1..2025 hold 491 leap days (506 − 20 + 5); Jul 15
    // is day-of-year 196.
    expect(dayNumberOf('2026-07-15')).toBe(739_811)
    // The week anchor formatDayHeading relies on: epoch day ≡ 0 (mod 7).
    expect(dayNumberOf('0001-01-01') % 7).toBe(0)
    expect(dayNumberOf('2026-07-15') % 7).toBe(2) // a Wednesday
  })

  test('inverts dayNumberOf exactly, across leap and century edges', () => {
    expect(dateFromDayNumber(0)).toBe('0001-01-01')
    expect(dateFromDayNumber(365)).toBe('0002-01-01')
    expect(dateFromDayNumber(1461)).toBe('0005-01-01')
    for (const date of [
      '0001-01-01',
      '1900-02-28', // century, non-leap
      '2000-02-29', // 400s century, leap
      '2024-02-29',
      '2100-02-28', // century, non-leap
      '9999-12-31',
    ]) {
      expect(dateFromDayNumber(dayNumberOf(date))).toBe(date)
    }
  })
})
