/**
 * Goal progress math — calendar-edge cases beyond the main suite (task 6.5):
 * the divisor is the CALENDAR-MONTH difference, so month lengths and the
 * day-of-month are irrelevant; the end of the CURRENT month is 0 months
 * left → null (pinned as implemented, not 1); a leap-day target and
 * 30/31-day chains divide exactly; the ceiling division is integer-exact at
 * extremes without ever building a float. Days never leak into the math:
 * `2026-12-31 → 2027-01-01` and `→ 2027-01-31` both leave 1 month.
 */
import { describe, expect, test } from 'vitest'

import {
  goalProgressFraction,
  requiredMonthlySavingMinor,
} from '../../../src/features/goals/progress'

const TODAY = '2026-12-15'

function required(
  targetMinor: number,
  savedMinor: number,
  targetDate: string | null,
  today = TODAY,
): number | null {
  return requiredMonthlySavingMinor({ targetMinor, savedMinor, targetDate, today })
}

describe('requiredMonthlySavingMinor: the current-month boundary', () => {
  test('the last day of THIS month is 0 months left → null (implemented behaviour)', () => {
    expect(required(1_000_000, 0, '2026-12-31')).toBeNull()
    // From the 1st of the month it is equally null — the day plays no part.
    expect(required(1_000_000, 0, '2026-12-31', '2026-12-01')).toBeNull()
    // A target EARLIER in the current month is also null (same month index).
    expect(required(1_000_000, 0, '2026-12-14')).toBeNull()
  })

  test('month-end today: any day of the next month leaves exactly 1', () => {
    expect(required(1_000_000, 250_000, '2027-01-01', '2026-12-31')).toBe(750_000)
    expect(required(1_000_000, 250_000, '2027-01-31', '2026-12-31')).toBe(750_000)
  })
})

describe('requiredMonthlySavingMinor: month lengths and leap days never matter', () => {
  test('30/31-day chains keep the divisor at the calendar-month count', () => {
    // 2027-01-31 → 2027-04-30 spans 31+28+31-day months but is 3 months.
    expect(required(1_000_000, 0, '2027-04-30', '2027-01-31')).toBe(333_334) // ceil(/3)
    // 2027-01-31 → 2027-08-31 is 7 months across a leap-free Feb.
    expect(required(1_000_000, 0, '2027-08-31', '2027-01-31')).toBe(142_858) // ceil(/7)
    // Exact division needs no rounding even across month lengths.
    expect(required(1_200_000, 0, '2027-04-30', '2027-01-31')).toBe(400_000)
  })

  test('a leap-day target and a leap-day today', () => {
    // Non-leap Feb 28 → leap Feb 29 of the next leap year: 48 months? No —
    // 2027-02 → 2028-02 is exactly 12 calendar months.
    expect(required(1_200_000, 0, '2028-02-29', '2027-02-28')).toBe(100_000)
    // FROM a leap day: to the 1st of the next month is 1 month.
    expect(required(1_000_000, 100_000, '2028-03-01', '2028-02-29')).toBe(900_000)
    // Leap-day target reached on the leap day itself: 0 months → null.
    expect(required(1_000_000, 0, '2028-02-29', '2028-02-29')).toBeNull()
    // An earlier day in the same month: still 0 calendar months → null.
    expect(required(1_000_000, 0, '2028-02-28', '2028-02-29')).toBeNull()
  })
})

describe('requiredMonthlySavingMinor: integer ceiling at the extremes', () => {
  test('one paise remaining spreads exactly over many months', () => {
    // ceil(1 / 6) = 1 — never 0, never a float.
    expect(required(600_001, 600_000, '2027-06-15')).toBe(1)
    // ceil(1 / 11_676) with a target ~973 years out: still 1, still exact.
    expect(required(1_000_000, 999_999, '2999-12-01')).toBe(1)
  })

  test('the ceiling result is always an integer for awkward divisors', () => {
    const results: Array<number | null> = [
      required(1_000_003, 7, '2027-07-14'), // 999_996 / 7
      required(1_000_003, 0, '2027-11-15'), // 1_000_003 / 11
      required(999_983, 0, '2029-11-15'), // prime-ish / 35
    ]
    for (const value of results) {
      expect(Number.isInteger(value)).toBe(true)
      expect(value).toBeGreaterThan(0)
    }
    // Spot-check the first: ceil(999_996/7) = 142_857 exactly (7×142_857).
    expect(results[0]).toBe(142_857)
  })

  test('fully funded wins over every date shape, including no date at all', () => {
    expect(required(500, 500, '2027-01-31')).toBe(0)
    expect(required(500, 501, '2027-01-31')).toBe(0)
    expect(required(500, 500, null)).toBe(0)
    expect(required(500, 500, TODAY)).toBe(0)
  })
})

describe('goalProgressFraction: display-only ratio edges', () => {
  test('one paise below and above the target', () => {
    expect(goalProgressFraction(999_999, 1_000_000)).toBe(0.999999)
    expect(goalProgressFraction(1_000_001, 1_000_000)).toBe(1.000001)
  })

  test('an overdrawn goal is a small negative fraction, not an error', () => {
    expect(goalProgressFraction(-1, 1_000_000)).toBe(-0.000001)
  })
})
