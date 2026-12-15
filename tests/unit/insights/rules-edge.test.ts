/**
 * Insight-rule edge cases beyond tests/unit/insights/rules.test.ts (task
 * 5.5): the far side of each boundary — other-user/other-currency isolation
 * inside a rule's inputs, the bps-rounding design of the savings rule,
 * non-integer z-score boundaries, window-label discipline of the slope rule
 * and the MAX_CARDS cap keeping the WORST offenders.
 *
 * Rules are pure: fixtures are plain read-model objects, no database.
 */
import { describe, expect, test } from 'vitest'

import { MAX_CARDS, SPIKE_MIN_INCREASE_MINOR } from '../../../src/features/insights/rules/thresholds'
import { categorySpikeRule } from '../../../src/features/insights/rules/category-spike'
import { largeTransactionRule } from '../../../src/features/insights/rules/large-transaction'
import { fastestGrowingRule } from '../../../src/features/insights/rules/fastest-growing'
import { savingsRateDropRule } from '../../../src/features/insights/rules/savings-rate'
import { runInsightRules } from '../../../src/features/insights/rules/run'
import type {
  InsightsReadModel,
  RuleCategoryMonth,
  RuleCategoryStats,
} from '../../../src/features/insights/schema'

const MONTH = '2026-07'
const PREVIOUS = '2026-06'

function emptyModel(overrides: Partial<InsightsReadModel> = {}): InsightsReadModel {
  return {
    month: MONTH,
    previousMonth: PREVIOUS,
    currentTotals: { month: MONTH, income: [], expenses: [] },
    previousTotals: { month: PREVIOUS, income: [], expenses: [] },
    trailingTotals: [],
    categoryMonths: [],
    categoryStats: [],
    monthExpenses: [],
    budgets: [],
    ...overrides,
  }
}

function categoryMonth(
  categoryId: string,
  month: string,
  currency: string,
  amountMinor: number,
  categoryName = 'Food & Dining',
): RuleCategoryMonth {
  return { categoryId, categoryName, month, currency, amountMinor }
}

function stats(overrides: Partial<RuleCategoryStats> = {}): RuleCategoryStats {
  return {
    categoryId: 'food',
    currency: 'INR',
    priorCount: 5,
    meanMinor: 100_000,
    stdDevMinor: 10_000,
    ...overrides,
  }
}

/* --------------------------------------------------------------------- *
 * Category spike: both currencies spiking independently; scale
 * --------------------------------------------------------------------- */
describe('categorySpikeRule edge cases', () => {
  test('fires one card PER currency when two currencies both spike', () => {
    // The SAME category spiking in two currencies: INR +₹500 exactly (+20%);
    // USD +$2,000 on $10,000 (exactly +20%). Each leg is checked within its
    // own currency (ADR-0005), the ₹500 minimum included (it is a
    // minor-unit-absolute threshold) — and the ids stay distinct because the
    // currency is part of the id.
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', PREVIOUS, 'INR', 250_000),
        categoryMonth('food', MONTH, 'INR', 300_000), // Δ 50_000
        categoryMonth('food', PREVIOUS, 'USD', 1_000_000),
        categoryMonth('food', MONTH, 'USD', 1_200_000), // Δ 200_000
      ],
    })
    const cards = categorySpikeRule(model)
    // Sorted by increase, largest first: USD (200_000) before INR (50_000).
    expect(cards.map((card) => card.id)).toEqual([
      'category-spike:food:USD',
      'category-spike:food:INR',
    ])
    expect(cards[1]?.body).toContain('₹3,000.00')
  })

  test(`the minimum increase is exactly ${SPIKE_MIN_INCREASE_MINOR} minor units, checked per currency`, () => {
    // USD Δ = 49_999 ($499.99): below the ₹500 leg even though it is a huge
    // dollar amount — the threshold is not currency-converted.
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food-usd', PREVIOUS, 'USD', 10_000_000),
        categoryMonth('food-usd', MONTH, 'USD', 10_049_999),
      ],
    })
    expect(categorySpikeRule(model)).toEqual([])
  })

  test('crore-scale paise stay integer-exact on both legs', () => {
    // ₹5 crore → ₹6 crore: Δ = 1e12 paise, Δ×5 = 5e12 = previous — fires.
    // The ×5 multiply must not drift at this scale (float ratios would).
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('big', PREVIOUS, 'INR', 5_000_000_000_000),
        categoryMonth('big', MONTH, 'INR', 6_000_000_000_000),
      ],
    })
    expect(categorySpikeRule(model)).toHaveLength(1)
  })
})

/* --------------------------------------------------------------------- *
 * Large transaction: currency isolation, low outliers, float boundaries
 * --------------------------------------------------------------------- */
describe('largeTransactionRule edge cases', () => {
  test('stats of another currency are not a baseline (no mixing)', () => {
    // The category has INR history only; a USD expense has no (category,
    // currency) baseline and must not borrow the INR stats.
    const model = emptyModel({
      categoryStats: [stats()],
      monthExpenses: [
        { id: 't-usd', categoryId: 'food', currency: 'USD', amountMinor: 900_000 },
      ],
    })
    expect(largeTransactionRule(model)).toEqual([])
  })

  test('a LOW outlier never fires, however many deviations it is away', () => {
    const model = emptyModel({
      categoryStats: [stats()],
      monthExpenses: [
        // ₹500 vs a ₹1,000 mean, ₹100 spread: |z| = 5 — but below the norm.
        { id: 't-low', categoryId: 'food', currency: 'INR', amountMinor: 50_000 },
      ],
    })
    expect(largeTransactionRule(model)).toEqual([])
  })

  test('fires above z = 3 with a non-integer mean (130_001 vs 130_000)', () => {
    const halfPaisa = stats({ meanMinor: 100_000.5 })
    const fires = emptyModel({
      categoryStats: [halfPaisa],
      monthExpenses: [
        { id: 't-hi', categoryId: 'food', currency: 'INR', amountMinor: 130_001 },
      ],
    })
    expect(largeTransactionRule(fires).map((card) => card.id)).toEqual([
      'large-transaction:t-hi',
    ])
    const no = emptyModel({
      categoryStats: [halfPaisa],
      monthExpenses: [
        { id: 't-lo', categoryId: 'food', currency: 'INR', amountMinor: 130_000 },
      ],
    })
    expect(largeTransactionRule(no)).toEqual([])
  })
})

/* --------------------------------------------------------------------- *
 * Fastest-growing: window-label discipline (only m−2 … m count)
 * --------------------------------------------------------------------- */
describe('fastestGrowingRule window edges', () => {
  test('a zero middle month does not break the slope (first and last decide)', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', '2026-05', 'INR', 100_000),
        // June absent → amounts[1] stays 0.
        categoryMonth('food', MONTH, 'INR', 200_000),
      ],
    })
    expect(fastestGrowingRule(model)).toHaveLength(1)
  })

  test('a row outside the 3-month window is ignored entirely', () => {
    // If m−3 leaked into the window as the first month, the huge April
    // amount would make the slope negative and the card would vanish — so
    // "the card fires" discriminates the window labels exactly.
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', '2026-04', 'INR', 9_999_999), // m−3
        categoryMonth('food', '2026-05', 'INR', 250_000), // m−2
        categoryMonth('food', PREVIOUS, 'INR', 300_000), // m−1
        categoryMonth('food', MONTH, 'INR', 350_000), // m
      ],
    })
    const cards = fastestGrowingRule(model)
    expect(cards).toHaveLength(1)
    expect(cards[0]?.body).toContain('Food & Dining')
  })
})

/* --------------------------------------------------------------------- *
 * Savings-rate drop: rounded-bps design and negative rates
 * --------------------------------------------------------------------- */
describe('savingsRateDropRule rounding edges', () => {
  const INCOME = 200_000
  /** A trailing month at `rate` bps via its expense total. */
  function trailingMonth(month: string, expenseMinor: number, withIncome = true) {
    return {
      month,
      income: withIncome ? [{ currency: 'INR', amountMinor: INCOME }] : [],
      expenses: withIncome ? [{ currency: 'INR', amountMinor: expenseMinor }] : [],
    }
  }
  // Rates 5000 / 4200 / 4400 bps → average 4533.333 → rounds to 4533.
  const trailing = [
    trailingMonth('2026-04', 100_000), // 5000 bps
    trailingMonth('2026-05', 116_000), // 4200 bps
    trailingMonth(PREVIOUS, 112_000), // 4400 bps
  ]

  test('the baseline is the ROUNDED average bps (4533.33 → 4533), then integer drop', () => {
    // Current at exactly 3533 bps: drop = 1000 → fires. A float percent
    // comparison (0.3533 vs 0.45333…) would be noise-prone here.
    const model = emptyModel({
      trailingTotals: trailing,
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [{ currency: 'INR', amountMinor: 129_340 }], // 3533 bps
      },
    })
    expect(savingsRateDropRule(model).map((card) => card.id)).toEqual([
      'savings-rate-drop:INR',
    ])
  })

  test('one bps above the rounded baseline does not fire (drop 999)', () => {
    const model = emptyModel({
      trailingTotals: trailing,
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [{ currency: 'INR', amountMinor: 129_320 }], // 3534 bps
      },
    })
    expect(savingsRateDropRule(model)).toEqual([])
  })

  test('spending beyond income gives a negative rate and still fires the drop', () => {
    const model = emptyModel({
      trailingTotals: trailing,
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [{ currency: 'INR', amountMinor: 500_000 }], // −15_000 bps
      },
    })
    const cards = savingsRateDropRule(model)
    expect(cards).toHaveLength(1)
    expect(cards[0]?.body).toContain('-150.0%')
  })

  test('trailing months WITHOUT income are filtered before averaging (2 of 3 suffice)', () => {
    const model = emptyModel({
      trailingTotals: [
        trailingMonth('2026-04', 100_000),
        trailingMonth('2026-05', 0, false), // no income → no rate
        trailingMonth(PREVIOUS, 100_000),
      ],
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [{ currency: 'INR', amountMinor: 120_000 }], // 4000 bps
      },
    })
    expect(savingsRateDropRule(model)).toHaveLength(1)
  })
})

/* --------------------------------------------------------------------- *
 * Runner: the MAX_CARDS cap keeps the largest increases
 * --------------------------------------------------------------------- */
describe('runInsightRules cap discipline', () => {
  test(`the ${MAX_CARDS}-card cap keeps the WORST spikes, not the first found`, () => {
    const categoryMonths: RuleCategoryMonth[] = []
    for (let i = 1; i <= 20; i++) {
      // prev ₹2,500 → curr ₹2,500 + ₹500·i: every category spikes (Δ ≥ 500
      // and Δ×5 ≥ 2_500_000 holds for every i ≥ 1), with DISTINCT increases
      // ₹500 … ₹10,000 so the sort is total.
      const increase = 50_000 * i
      categoryMonths.push(categoryMonth(`cat${i}`, PREVIOUS, 'INR', 250_000, `Cat ${i}`))
      categoryMonths.push(
        categoryMonth(`cat${i}`, MONTH, 'INR', 250_000 + increase, `Cat ${i}`),
      )
    }
    const cards = runInsightRules(emptyModel({ categoryMonths }))
    expect(cards).toHaveLength(MAX_CARDS)
    expect(cards[0]?.id).toBe('category-spike:cat20:INR') // largest increase first
    expect(cards[MAX_CARDS - 1]?.id).toBe('category-spike:cat9:INR')
    const ids = cards.map((card) => card.id)
    expect(ids).not.toContain('category-spike:cat1:INR')
    expect(ids).not.toContain('category-spike:cat8:INR')
  })
})
