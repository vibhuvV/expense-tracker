/**
 * Goal progress math (task 6.3, AC11.1) — pure boundary tests for
 * required-monthly-saving and the progress fraction. The documented
 * divide-by-zero behaviour: NO target date or a target date of TODAY/PAST
 * returns null (no full month remains); a fully-funded goal returns 0.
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
  return requiredMonthlySavingMinor({
    targetMinor,
    savedMinor,
    targetDate,
    today,
  })
}

describe('requiredMonthlySavingMinor', () => {
  test('no target date → null (nothing to compute against)', () => {
    expect(required(1_000_000, 0, null)).toBeNull()
  })

  test('target date TODAY → null (documented divide-by-zero behaviour)', () => {
    expect(required(1_000_000, 0, TODAY)).toBeNull()
  })

  test('target date in the past → null', () => {
    expect(required(1_000_000, 0, '2026-12-14')).toBeNull()
    expect(required(1_000_000, 0, '2020-01-01')).toBeNull()
  })

  test('target in the next month → the whole remaining amount (1 month left)', () => {
    expect(required(1_000_000, 250_000, '2027-01-10')).toBe(750_000)
  })

  test('ceil division: remaining not divisible by months left', () => {
    // 2026-12 → 2027-06 is 6 months; 1_000_000 / 6 = 166_666.67 → 166_667.
    expect(required(1_200_000, 200_000, '2027-06-15')).toBe(166_667)
    // 100 / 3 → 34 (ceiling, never a float).
    expect(required(100, 0, '2027-03-01')).toBe(34)
  })

  test('far future: the calendar-month difference is the divisor', () => {
    // 2026-12 → 2028-12 is 24 months; 1_000_000 / 24 = 41_666.67 → 41_667.
    expect(required(1_000_000, 0, '2028-12-01')).toBe(41_667)
    // A leap-year target counts calendar months: 2026-12 → 2028-02 is 14.
    expect(required(1_200_000, 0, '2028-02-29')).toBe(85_715)
  })

  test('fully funded → 0 (even with no date or a past date)', () => {
    expect(required(1_000_000, 1_000_000, '2027-06-15')).toBe(0)
    expect(required(1_000_000, 1_000_000, null)).toBe(0)
    expect(required(1_000_000, 1_000_000, '2020-01-01')).toBe(0)
  })

  test('overfunded → 0', () => {
    expect(required(1_000_000, 1_500_000, '2027-06-15')).toBe(0)
  })

  test('exact boundary: remaining divisible by months left needs no rounding', () => {
    expect(required(1_200_000, 0, '2027-12-15')).toBe(100_000) // 12 months
  })
})

describe('goalProgressFraction', () => {
  test('a quarter saved is 0.25', () => {
    expect(goalProgressFraction(250_000, 1_000_000)).toBe(0.25)
  })

  test('zero saved is 0, overfunded exceeds 1, withdrawals go negative', () => {
    expect(goalProgressFraction(0, 1_000_000)).toBe(0)
    expect(goalProgressFraction(1_500_000, 1_000_000)).toBe(1.5)
    expect(goalProgressFraction(-50_000, 1_000_000)).toBe(-0.05)
  })
})
