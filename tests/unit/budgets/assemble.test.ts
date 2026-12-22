/**
 * The budgets month assembler (task 6.1, AC8.2/AC8.5) — pure classification
 * tests: budget rows pair with their per-currency spend, statuses use the
 * integer thresholds, every row carries the server-composed reason, the
 * coverage figure is arithmetic on the same rows, and the unbudgeted list
 * holds exactly the categories with spend but no active budget (biggest
 * spend first).
 */
import { describe, expect, test } from 'vitest'

import {
  buildBudgetMonth,
  type BudgetRowLike,
  type SpentRowLike,
} from '../../../src/features/budgets/assemble'
import type { BudgetPeriodMonth } from '../../../src/features/budgets/periods'

const MONTH = '2026-06'

function budget(overrides: Partial<BudgetRowLike> = {}): BudgetRowLike {
  return {
    id: 'budget-1',
    categoryId: 'food',
    currency: 'INR',
    amountMinor: 100_000,
    effectiveFrom: `${MONTH}-01`,
    categoryName: 'Food',
    categoryColor: '#3b82f6',
    categoryIcon: 'utensils',
    categoryIsFixed: false,
    periodKind: 'monthly',
    openingCarryMinor: 0,
    carryCapMinor: null,
    ...overrides,
  }
}

function spent(overrides: Partial<SpentRowLike> = {}): SpentRowLike {
  return {
    categoryId: 'food',
    categoryName: 'Food',
    categoryColor: '#3b82f6',
    categoryIcon: 'utensils',
    currency: 'INR',
    total: 0,
    ...overrides,
  }
}

describe('buildBudgetMonth: budgets with spent, remaining and status', () => {
  test('pairs the budget with its per-currency spend and derives status', () => {
    const view = buildBudgetMonth(MONTH, [budget()], [spent({ total: 80_000 })])
    expect(view.budgets).toHaveLength(1)
    const row = view.budgets[0]
    expect(row).toMatchObject({
      id: 'budget-1',
      categoryId: 'food',
      currency: 'INR',
      budgetMinor: 100_000,
      spentMinor: 80_000,
      remainingMinor: 20_000,
      status: 'warning', // exactly 80 %
      reason: '₹200.00 left of ₹1,000.00 — 80 % or more used.',
      categoryIsFixed: false,
      effectiveFrom: '2026-06-01',
    })
    expect(view.unbudgeted).toHaveLength(0)
  })

  test('a budget with no spend row is ok at spent 0', () => {
    const view = buildBudgetMonth(MONTH, [budget()], [])
    expect(view.budgets[0]).toMatchObject({
      spentMinor: 0,
      remainingMinor: 100_000,
      status: 'ok',
      reason: '₹1,000.00 left of ₹1,000.00.',
    })
  })

  test('spend in another currency is NOT summed into the budget (ADR-0005)', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 10_000 }), spent({ currency: 'USD', total: 900_000 })],
    )
    // The budget sees only its own currency; the USD total is not merged.
    expect(view.budgets[0]).toMatchObject({
      spentMinor: 10_000,
      status: 'ok',
    })
  })

  test('over leads, then at limit, then warnings, then ok; within a state, the higher spend ratio', () => {
    const view = buildBudgetMonth(
      MONTH,
      [
        budget({ categoryId: 'a', categoryName: 'A', amountMinor: 100_000 }),
        budget({ categoryId: 'b', categoryName: 'B', amountMinor: 200_000 }),
        budget({ categoryId: 'c', categoryName: 'C', amountMinor: 100_000 }),
        budget({ categoryId: 'd', categoryName: 'D', amountMinor: 100_000 }),
        budget({ categoryId: 'e', categoryName: 'E', amountMinor: 100_000 }),
      ],
      [
        spent({ categoryId: 'a', categoryName: 'A', total: 120_000 }), // over
        spent({ categoryId: 'b', categoryName: 'B', total: 190_000 }), // 95 %
        spent({ categoryId: 'c', categoryName: 'C', total: 80_000 }), // 80 %
        spent({ categoryId: 'd', categoryName: 'D', total: 100_000 }), // at limit
        spent({ categoryId: 'e', categoryName: 'E', total: 10_000 }), // ok
      ],
    )
    expect(view.budgets.map((row) => row.categoryId)).toEqual([
      'a',
      'd',
      'b',
      'c',
      'e',
    ])
    expect(view.budgets.map((row) => row.status)).toEqual([
      'over',
      'at_limit',
      'warning',
      'warning',
      'ok',
    ])
  })
})

describe('buildBudgetMonth: the reason on every budget (AC8.2)', () => {
  test('a budget spent exactly to its limit is at limit, fully used, not over', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 100_000 })],
    )
    expect(view.budgets[0]).toMatchObject({
      status: 'at_limit',
      remainingMinor: 0,
      reason: 'Fully used — ₹1,000.00 of ₹1,000.00. Anything more is over.',
      categoryIsFixed: false,
    })
  })

  test('the same spend on a fixed commitment reads as paid in full', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget({ categoryIsFixed: true })],
      [spent({ total: 100_000 })],
    )
    expect(view.budgets[0]).toMatchObject({
      status: 'at_limit',
      categoryIsFixed: true,
      reason: 'Paid in full — exactly the ₹1,000.00 planned. Not an overrun.',
    })
  })

  test('an overrun states the amount over the limit', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 159_182 })],
    )
    expect(view.budgets[0]).toMatchObject({
      status: 'over',
      remainingMinor: -59_182,
      reason: '₹591.82 over the ₹1,000.00 limit.',
    })
  })
})

describe('buildBudgetMonth: coverage (AC8.5)', () => {
  test("reproduces the roadmap's December: 79.66 % of spending is budgeted", () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget({ amountMinor: 62_00_000 })],
      [
        spent({ total: 42_68_305 }),
        spent({
          categoryId: 'health',
          categoryName: 'Health',
          categoryColor: '#111111',
          categoryIcon: 'heart',
          total: 10_90_000,
        }),
      ],
    )
    expect(view.coverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: 42_68_305,
        unbudgetedMinor: 10_90_000,
        coveredPercent: 42_68_305 / (42_68_305 + 10_90_000),
      },
    ])
    const percent = (view.coverage[0]?.coveredPercent ?? 0) * 100
    expect(Math.round(percent * 100) / 100).toBe(79.66)
    // One decimal is what the page prints.
    expect(Math.round(percent * 10) / 10).toBe(79.7)
  })

  test('is arithmetic on the two lists, per currency, in currency order', () => {
    const view = buildBudgetMonth(
      MONTH,
      [
        budget({ categoryId: 'food', currency: 'INR', amountMinor: 500_000 }),
        budget({
          id: 'budget-imports',
          categoryId: 'imports',
          categoryName: 'Imports',
          currency: 'USD',
          amountMinor: 100_000,
        }),
      ],
      [
        spent({ total: 300_000 }),
        spent({
          categoryId: 'transport',
          categoryName: 'Transport',
          total: 100_000,
        }),
        spent({
          categoryId: 'imports',
          categoryName: 'Imports',
          currency: 'USD',
          total: 40_000,
        }),
        spent({
          categoryId: 'us-cash',
          categoryName: 'US cash',
          currency: 'USD',
          total: 10_000,
        }),
      ],
    )
    // Budgeted spend and unbudgeted spend, each summed straight off the
    // lists it was built from — never across currencies (ADR-0005).
    const sum = (
      rows: Array<{ currency: string; spentMinor: number }>,
      currency: string,
    ) =>
      rows
        .filter((row) => row.currency === currency)
        .reduce((total, row) => total + row.spentMinor, 0)
    expect(view.coverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: sum(view.budgets, 'INR'),
        unbudgetedMinor: sum(view.unbudgeted, 'INR'),
        coveredPercent: 0.75,
      },
      {
        currency: 'USD',
        budgetedMinor: sum(view.budgets, 'USD'),
        unbudgetedMinor: sum(view.unbudgeted, 'USD'),
        coveredPercent: 0.8,
      },
    ])
  })

  test('a month with budgets but no spending has no share to report', () => {
    expect(buildBudgetMonth(MONTH, [budget()], []).coverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: 0,
        unbudgetedMinor: 0,
        coveredPercent: null,
      },
    ])
    expect(buildBudgetMonth(MONTH, [], []).coverage).toEqual([])
  })

  test('a net-refund month reports the amounts but no share', () => {
    // Refunds exceed purchases in the budgeted category: a ratio against
    // the remainder would mislead, so the share is left undefined.
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [
        spent({ total: -10_000 }),
        spent({
          categoryId: 'transport',
          categoryName: 'Transport',
          total: 5_000,
        }),
      ],
    )
    expect(view.coverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: -10_000,
        unbudgetedMinor: 5_000,
        coveredPercent: null,
      },
    ])
  })

  test("a budgeted category's foreign-currency spend is in neither part, like the lists", () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ currency: 'USD', total: 100_000 })],
    )
    expect(view.coverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: 0,
        unbudgetedMinor: 0,
        coveredPercent: null,
      },
    ])
  })

  test('a month too large to total reports no coverage instead of failing', () => {
    // Two categories each spent near the money ceiling: the per-budget
    // figures are exact, but their sum is not a safe integer. The auxiliary
    // figure is dropped for that currency; the view itself still builds.
    const view = buildBudgetMonth(
      MONTH,
      [
        budget({
          id: 'b1',
          categoryId: 'big',
          categoryName: 'Big',
          amountMinor: 9_000_000_000_000_000,
        }),
        budget({
          id: 'b2',
          categoryId: 'vast',
          categoryName: 'Vast',
          amountMinor: 9_000_000_000_000_000,
        }),
      ],
      [
        spent({
          categoryId: 'big',
          categoryName: 'Big',
          total: 8_999_999_999_999_999,
        }),
        spent({
          categoryId: 'vast',
          categoryName: 'Vast',
          total: 8_999_999_999_999_999,
        }),
      ],
    )
    expect(view.budgets.map((row) => row.categoryId)).toEqual(['big', 'vast'])
    expect(view.coverage).toEqual([])
  })
})

describe('buildBudgetMonth: unbudgeted classification (AC8.5)', () => {
  test('categories with spend but no budget are listed with their spend', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [
        spent({ total: 50_000 }),
        spent({
          categoryId: 'transport',
          categoryName: 'Transport',
          categoryColor: '#111111',
          categoryIcon: 'car',
          total: 30_000,
        }),
        spent({
          categoryId: 'shopping',
          categoryName: 'Shopping',
          categoryColor: '#222222',
          categoryIcon: 'bag',
          total: 60_000,
        }),
      ],
    )
    expect(view.unbudgeted.map((row) => row.categoryId)).toEqual([
      'shopping',
      'transport',
    ])
    expect(view.unbudgeted[0]).toMatchObject({
      categoryName: 'Shopping',
      currency: 'INR',
      spentMinor: 60_000,
    })
  })

  test('a budgeted category never appears as unbudgeted, even with spend', () => {
    const view = buildBudgetMonth(MONTH, [budget()], [spent({ total: 50_000 })])
    expect(view.unbudgeted).toHaveLength(0)
  })

  test('a removed budget (no effective row) puts the category back on the unbudgeted list', () => {
    const view = buildBudgetMonth(
      MONTH,
      [], // nothing effective for this month
      [spent({ total: 50_000 })],
    )
    expect(view.budgets).toHaveLength(0)
    expect(view.unbudgeted[0]).toMatchObject({
      categoryId: 'food',
      spentMinor: 50_000,
    })
  })

  test('spend in a second currency of a budgeted category is not shown twice', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 50_000 }), spent({ currency: 'USD', total: 100_000 })],
    )
    // The category is budgeted (INR): neither list duplicates its USD spend
    // — iteration 1 is single-currency (INR); documented limitation.
    expect(view.unbudgeted).toHaveLength(0)
    expect(view.budgets[0]?.spentMinor).toBe(50_000)
  })
})

describe('buildBudgetMonth: extreme-magnitude ratio ordering', () => {
  test('cross-multiplied ordering stays exact at crore scales', () => {
    // spent/budget = 8_999_999_999_999_999/9_000_000_000_000_000 vs the
    // slightly smaller 8_999_999_999_999_998/9_000_000_000_000_000: the
    // cross products reach ~8.1e31, far past 2^53 — float math would call
    // them equal or flip them. The comparator stays exact (BigInt seam).
    const bigger = budget({
      id: 'budget-big',
      categoryId: 'big',
      categoryName: 'Big',
      amountMinor: 9_000_000_000_000_000,
    })
    const smaller = budget({
      id: 'budget-small',
      categoryId: 'small',
      categoryName: 'Small',
      amountMinor: 9_000_000_000_000_000,
    })
    const view = buildBudgetMonth(
      MONTH,
      [bigger, smaller],
      [
        spent({
          categoryId: 'big',
          categoryName: 'Big',
          total: 8_999_999_999_999_999,
        }),
        spent({
          categoryId: 'small',
          categoryName: 'Small',
          total: 8_999_999_999_999_998,
        }),
      ],
    )
    // Both warning (status tie) → the bigger ratio leads.
    expect(view.budgets[0]?.categoryId).toBe('big')
    expect(view.budgets[1]?.categoryId).toBe('small')
  })
})

/* ----------------------------------------------------------------------- *
 * BUD-01: the period fold on the wire (D7) and the AC8.5 coverage fix
 * ----------------------------------------------------------------------- */
const ROLLOVER_JUNE: BudgetPeriodMonth = {
  periodKind: 'rollover',
  baseMinor: 500_000,
  budgetMinor: 1_500_000,
  carryInMinor: 1_000_000,
  spentMinor: 1_090_000,
  carriesOutMinor: 410_000,
  annualMonthsElapsed: null,
  monthlyFundingMinor: null,
}

const ANNUAL_JUNE: BudgetPeriodMonth = {
  periodKind: 'annual',
  baseMinor: 600_000,
  budgetMinor: 600_000,
  carryInMinor: 0,
  spentMinor: 700_000, // year to date, NOT the month's ₹1,200.00
  carriesOutMinor: null,
  annualMonthsElapsed: 6,
  monthlyFundingMinor: 50_000,
}

describe('buildBudgetMonth with the period fold (BUD-01, D7)', () => {
  test('a rollover row carries the fold’s parts and the composed reason', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 1_090_000 })],
      new Map([['food|INR', ROLLOVER_JUNE]]),
    )
    expect(view.budgets[0]).toMatchObject({
      budgetMinor: 1_500_000, // the ALLOWANCE drives the status (D7)
      spentMinor: 1_090_000,
      remainingMinor: 410_000,
      status: 'ok',
      periodKind: 'rollover',
      baseMinor: 500_000,
      carryInMinor: 1_000_000,
      carriesOutMinor: 410_000,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
      reason:
        '₹4,100.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in).',
    })
  })

  test('mirrors the governing row’s stored carry settings onto the wire', () => {
    // The edit dialog prefills from these: the fold derives the carry, the
    // ROW stores the opening/cap knobs (plan §Model rule 3, §Readers).
    const view = buildBudgetMonth(
      MONTH,
      [
        budget({
          periodKind: 'rollover',
          openingCarryMinor: 1_000_000,
          carryCapMinor: 300_000,
        }),
      ],
      [spent({ total: 1_090_000 })],
      new Map([['food|INR', ROLLOVER_JUNE]]),
    )
    expect(view.budgets[0]).toMatchObject({
      openingCarryMinor: 1_000_000,
      carryCapMinor: 300_000,
    })
    // A monthly row stores 0/null (the SQL check enforces it) — the edit
    // dialog has nothing to prefill.
    const monthly = buildBudgetMonth(MONTH, [budget()], [])
    expect(monthly.budgets[0]).toMatchObject({
      openingCarryMinor: 0,
      carryCapMinor: null,
    })
  })

  test('an annual row reports year-to-date spend without inflating coverage (AC8.5)', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget({ amountMinor: 600_000 })],
      [spent({ total: 120_000 })], // the viewed month's spend
      new Map([['food|INR', ANNUAL_JUNE]]),
    )
    expect(view.budgets[0]).toMatchObject({
      periodKind: 'annual',
      budgetMinor: 600_000,
      spentMinor: 700_000, // year to date drives the status/remaining
      remainingMinor: -100_000,
      status: 'over',
      carryInMinor: 0,
      carriesOutMinor: null,
      annualMonthsElapsed: 6,
      monthlyFundingMinor: 50_000,
      reason: '₹1,000.00 over the ₹6,000.00 annual budget (year to date).',
    })
    // Coverage counts the VIEWED MONTH's spend (₹1,200.00), never the
    // year-to-date ₹7,000.00 the row's spentMinor carries.
    expect(view.coverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: 120_000,
        unbudgetedMinor: 0,
        coveredPercent: 1,
      },
    ])
  })

  test('a monthly fold entry assembles byte-identically to the constants', () => {
    const monthly: BudgetPeriodMonth = {
      periodKind: 'monthly',
      baseMinor: 100_000,
      budgetMinor: 100_000,
      carryInMinor: 0,
      spentMinor: 80_000,
      carriesOutMinor: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
    }
    const plain = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 80_000 })],
    )
    const folded = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 80_000 })],
      new Map([['food|INR', monthly]]),
    )
    expect(folded).toEqual(plain)
    expect(plain.budgets[0]).toMatchObject({
      periodKind: 'monthly',
      baseMinor: 100_000,
      carryInMinor: 0,
      carriesOutMinor: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
    })
  })
})
