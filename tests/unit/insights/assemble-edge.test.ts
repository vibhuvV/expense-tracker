/**
 * Pure assembly edge cases beyond tests/unit/insights/assemble.test.ts
 * (task 5.5): the leap-February 12-month axis, per-currency discipline in
 * every DTO builder, the top-8 tie at the boundary, the exactly-8 and
 * two-currency-overflow bucketing, negative savings rates and the
 * defensive empty-totals path.
 */
import { describe, expect, test } from 'vitest'

import {
  buildDashboardMonth,
  buildDeltas,
  buildKpis,
  buildReadModel,
  buildSeries,
  buildSpendingByCategory,
  type CategoryMonthRow,
  type MonthKindRow,
  type MonthRows,
} from '../../../src/features/insights/server/assemble'

const MONTH = '2026-07'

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

describe('buildDashboardMonth: the 12-label axis around leap February', () => {
  test("month '2024-04' spans 2023-05 … 2024-04 (leap Feb is a bucket)", () => {
    const dashboard = buildDashboardMonth(emptyRows('2024-04'))
    const labels = dashboard.series.months.map((entry) => entry.month)
    expect(labels).toHaveLength(12)
    expect(labels[0]).toBe('2023-05')
    expect(labels[9]).toBe('2024-02') // the leap February itself
    expect(labels[11]).toBe('2024-04')
    // Strictly ascending, no gaps — string order == calendar order for YYYY-MM.
    expect([...labels].sort()).toEqual(labels)
    expect(new Set(labels).size).toBe(12)
  })

  test('a leap DAY (2024-02-29) buckets under its own month label', () => {
    const dashboard = buildDashboardMonth({
      ...emptyRows('2024-04'),
      monthKindRows: [
        kindRow('2024-02', 'expense', 'INR', 10_000), // the 29th's row
        kindRow('2024-03', 'expense', 'INR', 20_000), // 2024-03-01 does NOT leak back
      ],
    })
    expect(dashboard.series.months[9]).toEqual({
      month: '2024-02',
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 10_000 }],
    })
    expect(dashboard.series.months[10]).toEqual({
      month: '2024-03',
      income: [],
      expenses: [{ currency: 'INR', amountMinor: 20_000 }],
    })
  })
})

describe('buildSeries: per-currency discipline', () => {
  test('two currencies in one month stay two entries, never summed', () => {
    const series = buildSeries(
      [
        kindRow('2026-01', 'income', 'INR', 400_000),
        kindRow('2026-01', 'income', 'USD', 500),
        kindRow('2026-01', 'expense', 'INR', 100_000),
      ],
      ['2026-01'],
    )
    expect(series.months[0]).toEqual({
      month: '2026-01',
      income: [
        { currency: 'INR', amountMinor: 400_000 },
        { currency: 'USD', amountMinor: 500 },
      ],
      expenses: [{ currency: 'INR', amountMinor: 100_000 }],
    })
  })
})

describe('buildKpis: negative and one-sided currencies', () => {
  test('income below expenses gives a NEGATIVE savings rate', () => {
    const kpis = buildKpis(
      [
        kindRow(MONTH, 'income', 'INR', 100_000),
        kindRow(MONTH, 'expense', 'INR', 150_000),
      ],
      MONTH,
    )
    expect(kpis.savings).toEqual([{ currency: 'INR', amountMinor: -50_000 }])
    expect(kpis.savingsRate).toEqual([{ currency: 'INR', rate: -0.5 }])
  })

  test('an income-only currency still lands in savings with rate 1', () => {
    const kpis = buildKpis([kindRow(MONTH, 'income', 'USD', 25_000)], MONTH)
    expect(kpis.income).toEqual([{ currency: 'USD', amountMinor: 25_000 }])
    expect(kpis.expenses).toEqual([])
    expect(kpis.savings).toEqual([{ currency: 'USD', amountMinor: 25_000 }])
    expect(kpis.savingsRate).toEqual([{ currency: 'USD', rate: 1 }])
  })
})

describe('buildDeltas: mixed currencies, new currency has no percent', () => {
  test('percent is null only for the currency without a previous month', () => {
    const deltas = buildDeltas(
      [
        kindRow(MONTH, 'expense', 'INR', 250_000),
        kindRow('2026-06', 'expense', 'INR', 200_000),
        kindRow(MONTH, 'expense', 'USD', 1_000),
      ],
      MONTH,
      '2026-06',
    )
    expect(deltas.expenses).toEqual([
      { currency: 'INR', amountMinor: 50_000, percent: 0.25 },
      { currency: 'USD', amountMinor: 1_000, percent: null },
    ])
    expect(deltas.income).toEqual([])
  })
})

describe('buildSpendingByCategory: boundary bucketing', () => {
  test('exactly eight categories → all sliced, no Other', () => {
    const rows = Array.from({ length: 8 }, (_, index) =>
      categoryRow({
        categoryId: `cat${index}`,
        total: 100_000 - index * 10_000,
      }),
    )
    const breakdown = buildSpendingByCategory(rows, MONTH, [
      { currency: 'INR', amountMinor: 520_000 },
    ])
    expect(breakdown.slices).toHaveLength(8)
    expect(breakdown.other).toEqual([])
  })

  test('a tie AT the 8th/9th boundary is broken by categoryId, loser → Other', () => {
    const bigIds = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']
    const rows = [
      ...bigIds.map((id, index) =>
        categoryRow({ categoryId: id, total: (800 - index * 100) * 1000 }),
      ),
      categoryRow({ categoryId: 'z-late', total: 100_000 }), // tied ₹1,000
      categoryRow({ categoryId: 'b-early', total: 100_000 }), // tied ₹1,000
    ]
    const breakdown = buildSpendingByCategory(rows, MONTH, [
      { currency: 'INR', amountMinor: 3_700_000 },
    ])
    expect(breakdown.slices).toHaveLength(8)
    // 'b-early' < 'z-late' lexicographically → it takes the 8th slice.
    expect(breakdown.slices[7]).toMatchObject({
      categoryId: 'b-early',
      amountMinor: 100_000,
    })
    // The Other bucket is the exact integer remainder: the tied loser only.
    expect(breakdown.other).toEqual([{ currency: 'INR', amountMinor: 100_000 }])
    // Shares are of that currency's grand total (3_700_000), not the top-8.
    expect(breakdown.slices[0]).toMatchObject({
      amountMinor: 800_000,
      sharePercent: 800_000 / 3_700_000,
    })
  })

  test('two currencies each overflowing top-8 bucket an Other per currency', () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, index) =>
        categoryRow({
          categoryId: `inr${index}`,
          currency: 'INR',
          total: 100_000 - index * 10_000,
        }),
      ),
      ...Array.from({ length: 10 }, (_, index) =>
        categoryRow({
          categoryId: `usd${index}`,
          currency: 'USD',
          total: 10_000 - index * 900,
        }),
      ),
    ]
    const breakdown = buildSpendingByCategory(rows, MONTH, [
      { currency: 'INR', amountMinor: 550_000 },
      { currency: 'USD', amountMinor: 59_500 },
    ])
    expect(breakdown.slices).toHaveLength(16)
    // INR Other: 550_000 − 520_000; USD Other: 59_500 − 54_800.
    expect(breakdown.other).toEqual([
      { currency: 'INR', amountMinor: 30_000 },
      { currency: 'USD', amountMinor: 4_700 },
    ])
  })

  test('empty totals are defensive: share 0 and no negative Other, no crash', () => {
    const breakdown = buildSpendingByCategory(
      [categoryRow({ total: 100_000 })],
      MONTH,
      [], // inconsistent input: no totals at all
    )
    expect(breakdown.slices[0]).toMatchObject({ sharePercent: 0 })
    expect(breakdown.other).toEqual([])
  })
})

describe('buildReadModel: trailing labels across the year end', () => {
  test("month '2026-01' trails 2025-10 … 2025-12", () => {
    const model = buildReadModel({
      ...emptyRows('2026-01'),
      monthKindRows: [
        kindRow('2025-10', 'expense', 'INR', 90_000),
        kindRow('2025-12', 'income', 'INR', 500_000),
      ],
    })
    expect(model.previousMonth).toBe('2025-12')
    expect(model.trailingTotals.map((entry) => entry.month)).toEqual([
      '2025-10',
      '2025-11',
      '2025-12',
    ])
    expect(model.trailingTotals[2]?.income).toEqual([
      { currency: 'INR', amountMinor: 500_000 },
    ])
    expect(model.previousTotals.income).toEqual([
      { currency: 'INR', amountMinor: 500_000 },
    ])
  })
})
