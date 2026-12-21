/**
 * Pure assembly of the insights read models (task 5.1): grouped SQL totals
 * in, dashboard DTOs and the rules' read model out. Hand-computed sums,
 * per-currency grouping (ADR-0005), year-boundary series axes, top-8 +
 * Other bucketing (AC7.3) and empty-input behaviour.
 */
import { describe, expect, test } from 'vitest'

import {
  buildDashboardMonth,
  buildDeltas,
  buildFixedVsVariable,
  buildKpis,
  buildReadModel,
  buildSeries,
  buildSpendingByCategory,
  totalsByCurrency,
  type CategoryMonthRow,
  type MonthKindRow,
  type MonthRows,
} from '../../../src/features/insights/server/assemble'

const MONTH = '2026-07'
const PREVIOUS = '2026-06'

function kindRow(
  month: string,
  kind: MonthKindRow['kind'],
  currency: string,
  total: number,
): MonthKindRow {
  return { month, kind, currency, total }
}

function categoryRow(
  overrides: Partial<CategoryMonthRow> = {},
): CategoryMonthRow {
  return {
    month: MONTH,
    categoryId: 'food',
    categoryName: 'Food & Dining',
    categoryColor: '#f97316',
    categoryIcon: 'utensils',
    isInvestment: false,
    currency: 'INR',
    txnCount: 1,
    total: 100_000,
    ...overrides,
  }
}

function emptyRows(month: string = MONTH): MonthRows {
  return {
    month,
    monthKindRows: [],
    categoryRows: [],
    splitRows: [],
    statsRows: [],
    expenseRows: [],
  }
}

describe('totalsByCurrency', () => {
  test('groups per currency and sorts by currency code', () => {
    expect(
      totalsByCurrency([
        { currency: 'USD', total: 500 },
        { currency: 'INR', total: 700 },
        { currency: 'INR', total: 300 },
      ]),
    ).toEqual([
      { currency: 'INR', amountMinor: 300 }, // SQL keys are unique; last row wins
      { currency: 'USD', amountMinor: 500 },
    ])
  })

  test('empty input gives an empty list', () => {
    expect(totalsByCurrency([])).toEqual([])
  })
})

describe('buildKpis', () => {
  test('KPIs equal the sums of the month (hand-computed, per currency)', () => {
    const kpis = buildKpis(
      [
        kindRow(MONTH, 'income', 'INR', 5_000_000),
        // SQL already grouped: one row per (month, kind, currency).
        kindRow(MONTH, 'expense', 'INR', 1_500_000),
        kindRow(MONTH, 'income', 'USD', 10_000),
        kindRow(MONTH, 'expense', 'USD', 2_500),
        // Another month's rows never leak into this month's KPIs.
        kindRow(PREVIOUS, 'expense', 'INR', 999_999),
      ],
      MONTH,
    )
    expect(kpis.income).toEqual([
      { currency: 'INR', amountMinor: 5_000_000 },
      { currency: 'USD', amountMinor: 10_000 },
    ])
    expect(kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: 1_500_000 },
      { currency: 'USD', amountMinor: 2_500 },
    ])
    expect(kpis.savings).toEqual([
      { currency: 'INR', amountMinor: 3_500_000 },
      { currency: 'USD', amountMinor: 7_500 },
    ])
    expect(kpis.savingsRate).toEqual([
      { currency: 'INR', rate: 0.7 },
      { currency: 'USD', rate: 0.75 },
    ])
  })

  test('savings can be negative; the rate is null without income', () => {
    const kpis = buildKpis([kindRow(MONTH, 'expense', 'INR', 800_000)], MONTH)
    expect(kpis.savings).toEqual([{ currency: 'INR', amountMinor: -800_000 }])
    expect(kpis.savingsRate).toEqual([{ currency: 'INR', rate: null }])
  })

  test('an empty month yields empty KPI lists', () => {
    expect(buildKpis([], MONTH)).toEqual({
      income: [],
      expenses: [],
      savings: [],
      savingsRate: [],
    })
  })
})

describe('buildDeltas', () => {
  test('amount and percent vs the previous month, per currency', () => {
    const deltas = buildDeltas(
      [
        kindRow(MONTH, 'expense', 'INR', 1_200_000),
        kindRow(PREVIOUS, 'expense', 'INR', 1_000_000),
        kindRow(MONTH, 'income', 'INR', 4_000_000),
        kindRow(PREVIOUS, 'income', 'INR', 5_000_000),
      ],
      MONTH,
      PREVIOUS,
    )
    expect(deltas.expenses).toEqual([
      { currency: 'INR', amountMinor: 200_000, percent: 0.2 },
    ])
    expect(deltas.income).toEqual([
      { currency: 'INR', amountMinor: -1_000_000, percent: -0.2 },
    ])
  })

  test('percent is null when the previous month had no data', () => {
    const deltas = buildDeltas(
      [kindRow(MONTH, 'expense', 'INR', 250_000)],
      MONTH,
      PREVIOUS,
    )
    expect(deltas.expenses).toEqual([
      { currency: 'INR', amountMinor: 250_000, percent: null },
    ])
  })
})

describe('buildSeries', () => {
  test('fills every label, no gaps, across a year boundary', () => {
    const months = ['2025-12', '2026-01', '2026-02']
    const series = buildSeries(
      [
        kindRow('2025-12', 'expense', 'INR', 100_000),
        kindRow('2026-01', 'income', 'INR', 400_000),
      ],
      months,
    )
    expect(series.months).toEqual([
      {
        month: '2025-12',
        income: [],
        expenses: [{ currency: 'INR', amountMinor: 100_000 }],
      },
      {
        month: '2026-01',
        income: [{ currency: 'INR', amountMinor: 400_000 }],
        expenses: [],
      },
      { month: '2026-02', income: [], expenses: [] },
    ])
  })
})

describe('buildFixedVsVariable', () => {
  test('splits the month by the SQL fixed flag, per currency', () => {
    const split = buildFixedVsVariable([
      { fixed: true, currency: 'INR', total: 1_050_000 },
      { fixed: false, currency: 'INR', total: 300_000 },
      { fixed: true, currency: 'USD', total: 1_000 },
    ])
    expect(split.fixed).toEqual([
      { currency: 'INR', amountMinor: 1_050_000 },
      { currency: 'USD', amountMinor: 1_000 },
    ])
    expect(split.variable).toEqual([{ currency: 'INR', amountMinor: 300_000 }])
  })
})

describe('buildSpendingByCategory', () => {
  test('keeps net refunds beyond the top eight in Other', () => {
    const categories = Array.from({ length: 8 }, (_, i) =>
      categoryRow({ categoryId: String(i), total: 100 }),
    )
    categories.push(categoryRow({ total: -300 }))
    expect(
      buildSpendingByCategory(categories, MONTH, [
        { currency: 'INR', amountMinor: 500 },
      ]).other,
    ).toEqual([{ currency: 'INR', amountMinor: -300 }])
  })

  test('top 8 slices per currency, remainder in Other', () => {
    const rows = Array.from({ length: 10 }, (_, index) =>
      categoryRow({
        categoryId: `cat${index}`,
        categoryName: `Cat ${index}`,
        // 1000 … 100 (rupees ×100): cat0 biggest … cat9 smallest
        total: 100_000 - index * 10_000,
      }),
    )
    const breakdown = buildSpendingByCategory(rows, MONTH, [
      { currency: 'INR', amountMinor: 550_000 },
    ])
    expect(breakdown.slices).toHaveLength(8)
    expect(breakdown.slices[0]).toMatchObject({
      categoryId: 'cat0',
      amountMinor: 100_000,
      sharePercent: 100_000 / 550_000,
      transactionCount: 1,
    })
    // Other = 550_000 − (100+90+…+30)k = 550_000 − 520_000
    expect(breakdown.other).toEqual([{ currency: 'INR', amountMinor: 30_000 }])
    expect(breakdown.totals).toEqual([
      { currency: 'INR', amountMinor: 550_000 },
    ])
  })

  test('no Other bucket when everything fits in the top 8', () => {
    const breakdown = buildSpendingByCategory(
      [categoryRow({ total: 100_000 })],
      MONTH,
      [{ currency: 'INR', amountMinor: 100_000 }],
    )
    expect(breakdown.slices).toHaveLength(1)
    expect(breakdown.other).toEqual([])
  })

  test('categories rank within their own currency', () => {
    const breakdown = buildSpendingByCategory(
      [
        categoryRow({ categoryId: 'inr', currency: 'INR', total: 400_000 }),
        categoryRow({ categoryId: 'usd', currency: 'USD', total: 100 }),
      ],
      MONTH,
      [
        { currency: 'INR', amountMinor: 400_000 },
        { currency: 'USD', amountMinor: 100 },
      ],
    )
    expect(breakdown.slices.map((slice) => slice.currency)).toEqual([
      'INR',
      'USD',
    ])
  })
})

describe('buildReadModel', () => {
  test('derives previous/trailing labels and maps the category rows', () => {
    const model = buildReadModel({
      ...emptyRows(MONTH),
      monthKindRows: [
        kindRow(MONTH, 'income', 'INR', 200_000),
        kindRow(MONTH, 'expense', 'INR', 120_000),
        kindRow(PREVIOUS, 'expense', 'INR', 100_000),
        kindRow('2026-04', 'expense', 'INR', 90_000),
      ],
      categoryRows: [categoryRow({ total: 120_000 })],
      statsRows: [
        {
          categoryId: 'food',
          currency: 'INR',
          priorCount: 5,
          meanMinor: 100_000,
          stdDevMinor: 10_000,
        },
      ],
      expenseRows: [
        { id: 't1', categoryId: 'food', currency: 'INR', amountMinor: 120_000 },
      ],
    })
    expect(model.previousMonth).toBe(PREVIOUS)
    expect(model.currentTotals.income).toEqual([
      { currency: 'INR', amountMinor: 200_000 },
    ])
    expect(model.previousTotals.expenses).toEqual([
      { currency: 'INR', amountMinor: 100_000 },
    ])
    // Trailing months are m−3, m−2, m−1, ascending.
    expect(model.trailingTotals.map((entry) => entry.month)).toEqual([
      '2026-04',
      '2026-05',
      PREVIOUS,
    ])
    expect(model.categoryMonths).toEqual([
      {
        categoryId: 'food',
        categoryName: 'Food & Dining',
        month: MONTH,
        currency: 'INR',
        amountMinor: 120_000,
      },
    ])
    expect(model.categoryStats).toHaveLength(1)
    expect(model.monthExpenses).toHaveLength(1)
  })
})

describe('buildDashboardMonth', () => {
  test('the series axis is 12 months ascending ending at the month', () => {
    const dashboard = buildDashboardMonth({
      ...emptyRows(MONTH),
      monthKindRows: [kindRow(MONTH, 'expense', 'INR', 500_000)],
      splitRows: [{ fixed: false, currency: 'INR', total: 500_000 }],
    })
    expect(dashboard.month).toBe(MONTH)
    expect(dashboard.series.months).toHaveLength(12)
    expect(dashboard.series.months[0]?.month).toBe('2025-08')
    expect(dashboard.series.months[11]).toEqual({
      month: MONTH,
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 500_000 }],
    })
    expect(dashboard.fixedVsVariable).toEqual({
      fixed: [],
      variable: [{ currency: 'INR', amountMinor: 500_000 }],
    })
  })

  // FIN-01: afterSpendingAndInvestments = savings − contributions, present
  // exactly when the reviewed contributions were handed in (opt-in).
  test('after opt-in the residual is savings minus contributions, per currency', () => {
    const dashboard = buildDashboardMonth(
      {
        ...emptyRows(MONTH),
        monthKindRows: [
          kindRow(MONTH, 'income', 'INR', 1_000_00),
          kindRow(MONTH, 'expense', 'INR', 350_00), // 100 consumption + 250 contribution
          kindRow(MONTH, 'income', 'USD', 200_00),
          kindRow(MONTH, 'expense', 'USD', 50_00), // no contributions in USD
        ],
      },
      [],
      [{ currency: 'INR', amountMinor: 250_00 }],
    )
    expect(dashboard.investmentReporting).toBe(true)
    expect(dashboard.afterSpendingAndInvestments).toEqual([
      // INR: savings 650 − contributions 250 → 400.
      { currency: 'INR', amountMinor: 400_00 },
      // USD has savings but no contributions, so it keeps the full savings.
      { currency: 'USD', amountMinor: 150_00 },
    ])
  })

  test('before opt-in the residual is absent and investments are the estimate', () => {
    const dashboard = buildDashboardMonth({
      ...emptyRows(MONTH),
      categoryRows: [categoryRow({ isInvestment: true, total: 250_00 })],
    })
    expect(dashboard.investmentReporting).toBe(false)
    expect(dashboard.afterSpendingAndInvestments).toBeUndefined()
    expect(dashboard.investments).toEqual([
      { currency: 'INR', amountMinor: 250_00 },
    ])
  })

  test('a negative residual is kept (a refund month can over-refund)', () => {
    const dashboard = buildDashboardMonth(
      {
        ...emptyRows(MONTH),
        monthKindRows: [
          kindRow(MONTH, 'expense', 'INR', 300_00), // contribution 500 − 200 refund
        ],
      },
      [],
      [{ currency: 'INR', amountMinor: 500_00 }],
    )
    expect(dashboard.afterSpendingAndInvestments).toEqual([
      // savings −300 − contributions 500 → −800, kept negative.
      { currency: 'INR', amountMinor: -800_00 },
    ])
  })
})
