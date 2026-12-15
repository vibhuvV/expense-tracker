/**
 * Budget status thresholds (task 6.1, AC8.2) — the boundaries ARE the
 * specification: OK below 80 %, WARNING at exactly 80 %, OVER at exactly
 * 100 %. Every comparison is integer-exact (status.ts) — the tests pin the
 * exact boundary values and the near-misses one paise either side, plus
 * huge budgets where the cross-multiplied form (spent×5 vs budget×4) would
 * overflow 2^53 if done naively.
 */
import { describe, expect, test } from 'vitest'

import { MAX_AMOUNT_MINOR } from '../../../src/lib/money'
import {
  budgetStatus,
  budgetWarningFloor,
} from '../../../src/features/budgets/status'

describe('budgetStatus: the 80 %/100 % boundaries', () => {
  const BUDGET = 100_000 // ₹1,000 in paise

  test('79.99 % is ok', () => {
    expect(budgetStatus(79_990, BUDGET)).toBe('ok')
    expect(budgetStatus(79_999, BUDGET)).toBe('ok')
  })

  test('exactly 80 % is warning', () => {
    expect(budgetStatus(80_000, BUDGET)).toBe('warning')
  })

  test('99.99 % is still warning', () => {
    expect(budgetStatus(99_990, BUDGET)).toBe('warning')
    expect(budgetStatus(99_999, BUDGET)).toBe('warning')
  })

  test('exactly 100 % is over', () => {
    expect(budgetStatus(100_000, BUDGET)).toBe('over')
  })

  test('above 100 % stays over', () => {
    expect(budgetStatus(150_000, BUDGET)).toBe('over')
  })

  test('zero spend is ok', () => {
    expect(budgetStatus(0, BUDGET)).toBe('ok')
  })

  test('warning fires at the exact boundary for budgets that are not divisible by 5', () => {
    // 80 % of ₹9,999.99 = ₹7,999.9992 → the smallest warning spend is ₹8,000.
    expect(budgetWarningFloor(999_999)).toBe(800_000)
    expect(budgetStatus(799_999, 999_999)).toBe('ok')
    expect(budgetStatus(800_000, 999_999)).toBe('warning')
    // 80 % of ₹0.01 = ₹0.008 → the single paise is already 100 % (over).
    expect(budgetWarningFloor(1)).toBe(1)
    expect(budgetStatus(1, 1)).toBe('over')
    // 80 % of ₹0.02 = ₹0.016 → the warning floor IS the budget itself, so
    // paise-sized budgets jump straight from ok to over without warning.
    expect(budgetWarningFloor(2)).toBe(2)
    expect(budgetStatus(1, 2)).toBe('ok')
  })

  test('status stays exact at the money ceiling (no float, no 2^53 overflow)', () => {
    const budget = MAX_AMOUNT_MINOR // 9_000_000_000_000_000
    expect(budgetWarningFloor(budget)).toBe(7_200_000_000_000_000) // exactly 80 %
    expect(budgetStatus(7_199_999_999_999_999, budget)).toBe('ok')
    expect(budgetStatus(7_200_000_000_000_000, budget)).toBe('warning')
    expect(budgetStatus(8_999_999_999_999_999, budget)).toBe('warning')
    expect(budgetStatus(budget, budget)).toBe('over')
  })

  test('odd huge budgets match the exact ceil(4/5·budget) boundary', () => {
    const budget = 8_999_999_999_999_999 // odd: 4/5·b = 7_199_999_999_999_999.2
    const floor = budgetWarningFloor(budget)
    expect(floor).toBe(7_200_000_000_000_000)
    expect(budgetStatus(floor - 1, budget)).toBe('ok')
    expect(budgetStatus(floor, budget)).toBe('warning')
  })
})
