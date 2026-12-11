/**
 * Pure recurring schedule engine (task 4.1, Architecture §6, ADR-0006/0007):
 * ISO `YYYY-MM-DD` strings in, ISO strings out — no `Date`, no I/O, no
 * framework. Month/quarter/year steps use Temporal's default `constrain`
 * overflow anchored to the ANCHOR date, so the phase never drifts
 * (31 Jan + 1M = 28 Feb, + 2M = 31 Mar; 29 Feb yearly = 28 Feb in common
 * years and 29 Feb in leap years).
 */
import { describe, expect, test } from 'vitest'

import {
  dueDatesForRule,
  nextOccurrence,
  occurrencesBetween,
  type RecurringFrequency,
  type RuleWindow,
  type Schedule,
} from '../../../src/features/recurring/engine/schedule'
import { isIsoDate } from '../../../src/lib/dates'

/** An active monthly rule anchored on the 31st, unbounded, generating now. */
function rule(overrides: Partial<RuleWindow> = {}): RuleWindow {
  return {
    status: 'active',
    startDate: '2026-01-31',
    endDate: null,
    generateFromDate: '2026-01-31',
    frequency: 'monthly',
    ...overrides,
  }
}

describe('occurrencesBetween', () => {
  test('monthly on the 31st clamps to February and springs back (Architecture §6 example)', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2026-01-31' }
    expect(occurrencesBetween(monthly, '2026-01-01', '2026-03-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ])
  })

  test('monthly on the 31st clamps every short month across a year of dates', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2026-01-31' }
    expect(occurrencesBetween(monthly, '2026-01-01', '2026-12-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2026-06-30',
      '2026-07-31',
      '2026-08-31',
      '2026-09-30',
      '2026-10-31',
      '2026-11-30',
      '2026-12-31',
    ])
  })

  test('monthly on the 30th clamps across February and recovers in March', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2025-12-30' }
    expect(occurrencesBetween(monthly, '2026-01-01', '2026-04-30')).toEqual([
      '2026-01-30',
      '2026-02-28',
      '2026-03-30',
      '2026-04-30',
    ])
  })

  test('monthly on the 31st in a leap year clamps onto Feb 29', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2024-01-31' }
    expect(occurrencesBetween(monthly, '2024-01-01', '2024-03-31')).toEqual([
      '2024-01-31',
      '2024-02-29',
      '2024-03-31',
    ])
  })

  test('yearly Feb 29 falls on Feb 28 in common years and Feb 29 in leap years', () => {
    const yearly: Schedule = { frequency: 'yearly', startDate: '2024-02-29' }
    expect(occurrencesBetween(yearly, '2024-01-01', '2032-12-31')).toEqual([
      '2024-02-29',
      '2025-02-28',
      '2026-02-28',
      '2027-02-28',
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
      '2031-02-28',
      '2032-02-29',
    ])
  })

  test('yearly Feb 29 treats 2100 as a common year (century rule)', () => {
    const yearly: Schedule = { frequency: 'yearly', startDate: '2096-02-29' }
    expect(occurrencesBetween(yearly, '2096-01-01', '2104-12-31')).toEqual([
      '2096-02-29',
      '2097-02-28',
      '2098-02-28',
      '2099-02-28',
      '2100-02-28', // divisible by 100 but not 400 → NOT a leap year
      '2101-02-28',
      '2102-02-28',
      '2103-02-28',
      '2104-02-29',
    ])
  })

  test('quarterly anchored on the 31st clamps and keeps the 3-month phase', () => {
    const quarterly: Schedule = {
      frequency: 'quarterly',
      startDate: '2026-01-31',
    }
    expect(occurrencesBetween(quarterly, '2026-01-01', '2027-12-31')).toEqual([
      '2026-01-31',
      '2026-04-30',
      '2026-07-31',
      '2026-10-31',
      '2027-01-31',
      '2027-04-30',
      '2027-07-31',
      '2027-10-31',
    ])
  })

  test('weekly crosses a month boundary and a year boundary', () => {
    const weekly: Schedule = { frequency: 'weekly', startDate: '2025-12-29' }
    expect(occurrencesBetween(weekly, '2025-12-01', '2026-01-31')).toEqual([
      '2025-12-29',
      '2026-01-05',
      '2026-01-12',
      '2026-01-19',
      '2026-01-26',
    ])
  })

  test('bounds are inclusive: occurrences exactly on fromDate and toDate count', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2026-01-31' }
    expect(occurrencesBetween(monthly, '2026-02-28', '2026-03-31')).toEqual([
      '2026-02-28',
      '2026-03-31',
    ])
    const weekly: Schedule = { frequency: 'weekly', startDate: '2025-12-29' }
    expect(occurrencesBetween(weekly, '2026-01-05', '2026-01-19')).toEqual([
      '2026-01-05',
      '2026-01-12',
      '2026-01-19',
    ])
  })

  test('returns [] when fromDate is after toDate', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2026-01-31' }
    expect(occurrencesBetween(monthly, '2026-03-01', '2026-02-01')).toEqual([])
  })

  test('returns [] when the whole range lies before the anchor', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2026-06-30' }
    expect(occurrencesBetween(monthly, '2026-01-01', '2026-05-31')).toEqual([])
  })

  test('rejects malformed or impossible ISO days', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2026-01-31' }
    expect(() =>
      occurrencesBetween(monthly, '2026-02-30', '2026-12-31'),
    ).toThrow()
    expect(() =>
      occurrencesBetween(monthly, '2026-1-5', '2026-12-31'),
    ).toThrow()
    expect(() =>
      occurrencesBetween(monthly, '2026-01-01', 'not-a-date'),
    ).toThrow()
  })
})

describe('nextOccurrence', () => {
  test('returns the anchor itself when queried on the anchor', () => {
    expect(
      nextOccurrence(
        { frequency: 'monthly', startDate: '2026-01-31' },
        '2026-01-31',
      ),
    ).toBe('2026-01-31')
  })

  test('returns the anchor when queried before it (future anchor beyond any scan horizon)', () => {
    expect(
      nextOccurrence(
        { frequency: 'monthly', startDate: '2035-06-15' },
        '2026-01-01',
      ),
    ).toBe('2035-06-15')
  })

  test('returns the next weekly occurrence just after one, and the exact one on the day', () => {
    const weekly: Schedule = { frequency: 'weekly', startDate: '2026-01-05' }
    expect(nextOccurrence(weekly, '2026-01-06')).toBe('2026-01-12')
    expect(nextOccurrence(weekly, '2026-01-12')).toBe('2026-01-12')
  })

  test('walks the clamped month-end chain without drifting the phase', () => {
    const monthly: Schedule = { frequency: 'monthly', startDate: '2026-01-31' }
    expect(nextOccurrence(monthly, '2026-02-01')).toBe('2026-02-28')
    expect(nextOccurrence(monthly, '2026-02-28')).toBe('2026-02-28')
    expect(nextOccurrence(monthly, '2026-03-01')).toBe('2026-03-31')
    expect(nextOccurrence(monthly, '2026-04-01')).toBe('2026-04-30')
  })

  test('yearly Feb 29 lands on Feb 28 in common years, Feb 29 in leap years', () => {
    const yearly: Schedule = { frequency: 'yearly', startDate: '2024-02-29' }
    expect(nextOccurrence(yearly, '2025-01-01')).toBe('2025-02-28')
    expect(nextOccurrence(yearly, '2028-01-01')).toBe('2028-02-29')
  })
})

describe('dueDatesForRule', () => {
  test('generates nothing unless the rule is active', () => {
    expect(dueDatesForRule(rule({ status: 'paused' }), '2026-06-30')).toEqual(
      [],
    )
    expect(
      dueDatesForRule(rule({ status: 'cancelled' }), '2026-06-30'),
    ).toEqual([])
  })

  test('includes the occurrence falling exactly on endDate (inclusive)', () => {
    const bounded = rule({ endDate: '2026-03-31' })
    expect(dueDatesForRule(bounded, '2026-12-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ])
  })

  test('excludes the day after endDate', () => {
    const bounded = rule({ endDate: '2026-03-30' })
    expect(dueDatesForRule(bounded, '2026-12-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
    ])
  })

  test('starts at generateFromDate, not startDate — no backfill', () => {
    const resumed = rule({ generateFromDate: '2026-03-15' })
    expect(dueDatesForRule(resumed, '2026-06-30')).toEqual([
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2026-06-30',
    ])
  })

  test('clamps the horizon to today even when endDate is later or absent', () => {
    expect(
      dueDatesForRule(rule({ endDate: '2027-06-30' }), '2026-03-15'),
    ).toEqual(['2026-01-31', '2026-02-28'])
    expect(dueDatesForRule(rule(), '2026-03-15')).toEqual([
      '2026-01-31',
      '2026-02-28',
    ])
  })

  test('includes an occurrence due exactly today (generateFromDate inclusive)', () => {
    const created = rule({
      startDate: '2026-01-10',
      generateFromDate: '2026-02-10',
    })
    expect(dueDatesForRule(created, '2026-02-10')).toEqual(['2026-02-10'])
  })

  test('returns [] when generateFromDate is after the horizon (nothing due yet)', () => {
    const future = rule({
      startDate: '2026-06-01',
      generateFromDate: '2026-06-01',
    })
    expect(dueDatesForRule(future, '2026-05-31')).toEqual([])
  })

  test('honours the frequency of the rule', () => {
    const weeklyRule = rule({ frequency: 'weekly', startDate: '2026-02-02' })
    expect(dueDatesForRule(weeklyRule, '2026-02-28')).toEqual([
      '2026-02-02',
      '2026-02-09',
      '2026-02-16',
      '2026-02-23',
    ])
  })
})

describe('schedule invariants', () => {
  test.each<{ frequency: RecurringFrequency; startDate: string }>([
    { frequency: 'weekly', startDate: '2025-12-29' },
    { frequency: 'weekly', startDate: '2026-01-01' },
    { frequency: 'monthly', startDate: '2026-01-31' },
    { frequency: 'monthly', startDate: '2026-01-30' },
    { frequency: 'monthly', startDate: '2026-02-28' },
    { frequency: 'quarterly', startDate: '2026-03-31' },
    { frequency: 'quarterly', startDate: '2026-05-31' },
    { frequency: 'yearly', startDate: '2024-02-29' },
    { frequency: 'yearly', startDate: '2026-12-31' },
  ])(
    '$frequency anchored on $startDate: occurrences are strictly ascending, unique and valid ISO',
    ({ frequency, startDate }) => {
      const dates = occurrencesBetween(
        { frequency, startDate },
        '2024-01-01',
        '2036-12-31',
      )
      expect(dates.length).toBeGreaterThan(5)
      expect(new Set(dates).size).toBe(dates.length)
      for (const [index, date] of dates.entries()) {
        expect(isIsoDate(date)).toBe(true)
        if (index > 0) expect(date > dates[index - 1]!).toBe(true)
      }
    },
  )

  test('never mutates its inputs', () => {
    const schedule: Schedule = { frequency: 'monthly', startDate: '2026-01-31' }
    const scheduleSnapshot = { ...schedule }
    occurrencesBetween(schedule, '2026-01-01', '2026-06-30')
    nextOccurrence(schedule, '2026-02-01')
    expect(schedule).toEqual(scheduleSnapshot)

    const bounded = rule({ endDate: '2026-05-31' })
    const ruleSnapshot = { ...bounded }
    dueDatesForRule(bounded, '2026-04-15')
    expect(bounded).toEqual(ruleSnapshot)
  })
})
