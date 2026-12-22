/**
 * Budget status thresholds (task 6.1, AC8.2 as amended by FIN-02) — the
 * boundaries ARE the specification: OK below 80 %, WARNING at exactly 80 %,
 * AT LIMIT at exactly 100 % (paid to the limit — not an overrun), OVER
 * above 100 %. Every comparison is integer-exact (status.ts) — the tests
 * pin the exact boundary values and the near-misses one paise either side,
 * plus huge budgets where the cross-multiplied form (spent×5 vs budget×4)
 * would overflow 2^53 if done naively.
 */
import { describe, expect, test } from 'vitest'

import { MAX_AMOUNT_MINOR } from '../../../src/lib/money'
import {
  budgetReason,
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

  test('exactly 100 % is at limit, never over', () => {
    expect(budgetStatus(100_000, BUDGET)).toBe('at_limit')
  })

  test('above 100 % is over', () => {
    expect(budgetStatus(100_001, BUDGET)).toBe('over')
    expect(budgetStatus(150_000, BUDGET)).toBe('over')
  })

  test('zero spend is ok', () => {
    expect(budgetStatus(0, BUDGET)).toBe('ok')
  })

  test('a net-refund month (negative spend) is ok', () => {
    expect(budgetStatus(-1, BUDGET)).toBe('ok')
    expect(budgetStatus(-500_000, BUDGET)).toBe('ok')
  })

  test('a zero budget is total: no spending is not an overrun, any spending is over', () => {
    expect(budgetStatus(0, 0)).toBe('ok')
    expect(budgetStatus(-5, 0)).toBe('ok')
    expect(budgetStatus(1, 0)).toBe('over')
  })

  test('each boundary fires exactly for budgets that are not divisible by 5', () => {
    // 80 % of ₹9,999.99 = ₹7,999.9992 → the smallest warning spend is ₹8,000.
    expect(budgetWarningFloor(999_999)).toBe(800_000)
    expect(budgetStatus(799_999, 999_999)).toBe('ok')
    expect(budgetStatus(800_000, 999_999)).toBe('warning')
    // One paise under the budget is still a warning; the budget itself is
    // the limit; one paise more is over.
    expect(budgetStatus(999_998, 999_999)).toBe('warning')
    expect(budgetStatus(999_999, 999_999)).toBe('at_limit')
    expect(budgetStatus(1_000_000, 999_999)).toBe('over')
  })

  test('paise-sized budgets skip the warning band but keep the limit', () => {
    // 80 % of ₹0.01 = ₹0.008 → the warning floor IS the budget itself.
    expect(budgetWarningFloor(1)).toBe(1)
    expect(budgetStatus(1, 1)).toBe('at_limit')
    // 80 % of ₹0.02 = ₹0.016 → the floor is the budget, so one paise is ok
    // and the budget itself is the limit.
    expect(budgetWarningFloor(2)).toBe(2)
    expect(budgetStatus(1, 2)).toBe('ok')
    expect(budgetStatus(2, 2)).toBe('at_limit')
    // ₹0.05: 80 % is exactly ₹0.04 — the smallest budget with a warning.
    expect(budgetStatus(4, 5)).toBe('warning')
    expect(budgetStatus(5, 5)).toBe('at_limit')
  })

  test('status stays exact at the money ceiling (no float, no 2^53 overflow)', () => {
    const budget = MAX_AMOUNT_MINOR // 9_000_000_000_000_000
    expect(budgetWarningFloor(budget)).toBe(7_200_000_000_000_000) // exactly 80 %
    expect(budgetStatus(7_199_999_999_999_999, budget)).toBe('ok')
    expect(budgetStatus(7_200_000_000_000_000, budget)).toBe('warning')
    expect(budgetStatus(8_999_999_999_999_999, budget)).toBe('warning')
    expect(budgetStatus(budget, budget)).toBe('at_limit')
  })

  test('odd huge budgets match the exact ceil(4/5·budget) boundary', () => {
    const budget = 8_999_999_999_999_999 // odd: 4/5·b = 7_199_999_999_999_999.2
    const floor = budgetWarningFloor(budget)
    expect(floor).toBe(7_200_000_000_000_000)
    expect(budgetStatus(floor - 1, budget)).toBe('ok')
    expect(budgetStatus(floor, budget)).toBe('warning')
    expect(budgetStatus(budget, budget)).toBe('at_limit')
  })
})

describe('budgetReason: the server-composed reason for every state (AC8.2)', () => {
  const BUDGET = 50_000 // ₹500 in paise

  test('ok states what is left of the limit', () => {
    expect(budgetReason(30_000, BUDGET, 'INR', false)).toBe(
      '₹200.00 left of ₹500.00.',
    )
  })

  test('warning adds the threshold the state rests on', () => {
    expect(budgetReason(40_000, BUDGET, 'INR', false)).toBe(
      '₹100.00 left of ₹500.00 — 80 % or more used.',
    )
  })

  test('at limit on a fixed commitment reads as paid in full', () => {
    expect(budgetReason(BUDGET, BUDGET, 'INR', true)).toBe(
      'Paid in full — exactly the ₹500.00 planned. Not an overrun.',
    )
  })

  test('at limit on any other category reads as fully used', () => {
    expect(budgetReason(BUDGET, BUDGET, 'INR', false)).toBe(
      'Fully used — ₹500.00 of ₹500.00. Anything more is over.',
    )
  })

  test('over states the overrun against the limit', () => {
    expect(budgetReason(60_000, BUDGET, 'INR', false)).toBe(
      '₹100.00 over the ₹500.00 limit.',
    )
  })

  test('the fixed flag changes only the at-limit wording', () => {
    expect(budgetReason(60_000, BUDGET, 'INR', true)).toBe(
      '₹100.00 over the ₹500.00 limit.',
    )
    expect(budgetReason(30_000, BUDGET, 'INR', true)).toBe(
      '₹200.00 left of ₹500.00.',
    )
  })

  test('a net-refund month shows the credit as room left', () => {
    expect(budgetReason(-10_000, BUDGET, 'INR', false)).toBe(
      '₹600.00 left of ₹500.00.',
    )
  })

  test('a zero budget stays total', () => {
    expect(budgetReason(0, 0, 'INR', false)).toBe('₹0.00 left of ₹0.00.')
    expect(budgetReason(500, 0, 'INR', false)).toBe(
      '₹5.00 over the ₹0.00 limit.',
    )
  })

  test('amounts format with the budget currency', () => {
    expect(budgetReason(30_000, BUDGET, 'USD', false)).toBe(
      '$200.00 left of $500.00.',
    )
  })
})

describe('budgetReason: period-aware wording (BUD-01)', () => {
  // The roadmap's health fixture: allowance ₹15,000.00 = carry ₹10,000.00 +
  // base ₹5,000.00. All amounts below are integer paise of these rupees.
  const ROLLOVER = {
    periodKind: 'rollover' as const,
    carryInMinor: 1_000_000,
  }
  const ANNUAL = { periodKind: 'annual' as const, carryInMinor: 0 }
  const ALLOWANCE = 1_500_000 // ₹15,000.00
  const YEAR = 6_000_000 // ₹60,000.00
  const BUDGET = 50_000 // ₹500.00

  test('a monthly context (or none) keeps the plain wording byte-identical', () => {
    const monthly = { periodKind: 'monthly' as const, carryInMinor: 0 }
    for (const period of [undefined, monthly]) {
      expect(budgetReason(30_000, BUDGET, 'INR', false, period)).toBe(
        '₹200.00 left of ₹500.00.',
      )
      expect(budgetReason(BUDGET, BUDGET, 'INR', true, period)).toBe(
        'Paid in full — exactly the ₹500.00 planned. Not an overrun.',
      )
    }
  })

  test('rollover ok composes the carry into the sentence', () => {
    expect(budgetReason(1_090_000, ALLOWANCE, 'INR', false, ROLLOVER)).toBe(
      '₹4,100.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in).',
    )
  })

  test('rollover warning keeps the threshold note after the carry', () => {
    expect(budgetReason(1_250_000, ALLOWANCE, 'INR', false, ROLLOVER)).toBe(
      '₹2,500.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in) — 80 % or more used.',
    )
  })

  test('rollover at limit notes that nothing carries, fixed or not', () => {
    expect(budgetReason(ALLOWANCE, ALLOWANCE, 'INR', false, ROLLOVER)).toBe(
      'Fully used — ₹15,000.00 of the ₹15,000.00 allowance. Nothing carries to next month.',
    )
    expect(budgetReason(ALLOWANCE, ALLOWANCE, 'INR', true, ROLLOVER)).toBe(
      'Paid in full — exactly the ₹15,000.00 planned. Not an overrun. Nothing carries to next month.',
    )
  })

  test('rollover over reads against the allowance, with the no-carry note', () => {
    expect(budgetReason(1_599_182, ALLOWANCE, 'INR', false, ROLLOVER)).toBe(
      '₹991.82 over the ₹15,000.00 allowance — nothing carries to next month.',
    )
  })

  test('annual frames spend as year to date', () => {
    expect(budgetReason(1_200_000, YEAR, 'INR', false, ANNUAL)).toBe(
      '₹48,000.00 left of the ₹60,000.00 annual budget (year to date).',
    )
    expect(budgetReason(4_900_000, YEAR, 'INR', false, ANNUAL)).toBe(
      '₹11,000.00 left of the ₹60,000.00 annual budget (year to date) — 80 % or more used.',
    )
    expect(budgetReason(YEAR, YEAR, 'INR', false, ANNUAL)).toBe(
      'Fully used — ₹60,000.00 of the ₹60,000.00 annual budget (year to date). Anything more is over.',
    )
    expect(budgetReason(6_500_000, YEAR, 'INR', false, ANNUAL)).toBe(
      '₹5,000.00 over the ₹60,000.00 annual budget (year to date).',
    )
  })

  test('annual at limit on a fixed commitment reads paid for the year', () => {
    expect(budgetReason(YEAR, YEAR, 'INR', true, ANNUAL)).toBe(
      'Paid in full — exactly the ₹60,000.00 planned for the year. Not an overrun.',
    )
  })
})
