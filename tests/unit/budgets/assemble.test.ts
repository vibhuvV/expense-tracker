/**
 * The budgets month assembler (task 6.1, AC8.2/AC8.5) — pure classification
 * tests: budget rows pair with their per-currency spend, statuses use the
 * integer thresholds, and the unbudgeted list holds exactly the categories
 * with spend but no active budget (biggest spend first).
 */
import { describe, expect, test } from 'vitest'

import {
  buildBudgetMonth,
  type BudgetRowLike,
  type SpentRowLike,
} from '../../../src/features/budgets/assemble'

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
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 80_000 })],
    )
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
    })
  })

  test('spend in another currency is NOT summed into the budget (ADR-0005)', () => {
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [
        spent({ total: 10_000 }),
        spent({ currency: 'USD', total: 900_000 }),
      ],
    )
    // The budget sees only its own currency; the USD total is not merged.
    expect(view.budgets[0]).toMatchObject({
      spentMinor: 10_000,
      status: 'ok',
    })
  })

  test('over budget leads the list, then the higher spend ratio', () => {
    const view = buildBudgetMonth(
      MONTH,
      [
        budget({ categoryId: 'a', categoryName: 'A', amountMinor: 100_000 }),
        budget({ categoryId: 'b', categoryName: 'B', amountMinor: 200_000 }),
        budget({ categoryId: 'c', categoryName: 'C', amountMinor: 100_000 }),
      ],
      [
        spent({ categoryId: 'a', categoryName: 'A', total: 120_000 }), // over
        spent({ categoryId: 'b', categoryName: 'B', total: 190_000 }), // 95 %
        spent({ categoryId: 'c', categoryName: 'C', total: 80_000 }), // 80 %
      ],
    )
    expect(view.budgets.map((row) => row.categoryId)).toEqual(['a', 'b', 'c'])
    expect(view.budgets.map((row) => row.status)).toEqual([
      'over',
      'warning',
      'warning',
    ])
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
    const view = buildBudgetMonth(
      MONTH,
      [budget()],
      [spent({ total: 50_000 })],
    )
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
      [
        spent({ total: 50_000 }),
        spent({ currency: 'USD', total: 100_000 }),
      ],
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
