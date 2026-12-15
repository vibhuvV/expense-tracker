/**
 * Insight rules (task 5.2, AC7.5) — pure boundary tests. Every rule must
 * fire AT its threshold and NOT below it:
 *
 * - category spike: exactly +20% AND +₹500 fires; either leg short → no.
 * - unusually large transaction: z strictly > 3 with ≥ 5 prior transactions;
 *   z = 3 exactly or 4 priors → no.
 * - fastest-growing: 3-month least-squares slope (integer form: last − first
 *   ≥ 2 × ₹500/month), gated on a non-empty first month and a ₹1,500 total.
 * - savings-rate drop: rounded basis-point drop ≥ 1000 (10 pp) vs the
 *   trailing average, needing ≥ 2 trailing months with income.
 *
 * Rules are pure: fixtures are plain read-model objects, no database.
 */
import { describe, expect, test } from 'vitest'

import {
  MAX_CARDS,
  RULE_IDS,
  SAVINGS_RATE_DROP_BPS,
  SPIKE_MIN_INCREASE_MINOR,
  SLOPE_MIN_GROWTH_MINOR_PER_MONTH,
  Z_MIN_PRIOR_COUNT,
  Z_SCORE_THRESHOLD,
} from '../../../src/features/insights/rules/thresholds'
import { categorySpikeRule } from '../../../src/features/insights/rules/category-spike'
import { largeTransactionRule } from '../../../src/features/insights/rules/large-transaction'
import { fastestGrowingRule } from '../../../src/features/insights/rules/fastest-growing'
import { savingsRateDropRule } from '../../../src/features/insights/rules/savings-rate'
import { runInsightRules } from '../../../src/features/insights/rules/run'
import type {
  InsightsReadModel,
  RuleCategoryMonth,
  RuleExpense,
} from '../../../src/features/insights/schema'

const MONTH = '2026-07'
const PREVIOUS = '2026-06'

/** An empty-but-wellformed read model for one month view. */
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
  categoryName: string,
): RuleCategoryMonth {
  return { categoryId, categoryName, month, currency, amountMinor }
}

function expense(
  id: string,
  categoryId: string,
  amountMinor: number,
  currency = 'INR',
): RuleExpense {
  return { id, categoryId, currency, amountMinor }
}

/* --------------------------------------------------------------------- *
 * Threshold contract: the constants ARE the specification (Architecture §8)
 * --------------------------------------------------------------------- */
describe('thresholds contract', () => {
  test('the published thresholds hold their specified values', () => {
    expect(SPIKE_MIN_INCREASE_MINOR).toBe(50_000) // ₹500 in paise
    expect(Z_SCORE_THRESHOLD).toBe(3)
    expect(Z_MIN_PRIOR_COUNT).toBe(5)
    expect(SLOPE_MIN_GROWTH_MINOR_PER_MONTH).toBe(50_000) // ₹500/month
    expect(SAVINGS_RATE_DROP_BPS).toBe(1000) // 10 percentage points
    expect(MAX_CARDS).toBe(12)
    expect(RULE_IDS.spike).toBe('category-spike')
    expect(RULE_IDS.largeTransaction).toBe('large-transaction')
    expect(RULE_IDS.fastestGrowing).toBe('fastest-growing-categories')
    expect(RULE_IDS.savingsRate).toBe('savings-rate-drop')
  })
})

/* --------------------------------------------------------------------- *
 * Category spike: ≥ 20% AND ≥ ₹500 vs last month (integer-exact checks:
 * delta ≥ 50_000 and delta × 5 ≥ previous — never float boundary drift)
 * --------------------------------------------------------------------- */
describe('categorySpikeRule', () => {
  const NAME = 'Food & Dining'

  test('fires at exactly +20% and +₹500', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', PREVIOUS, 'INR', 250_000, NAME),
        categoryMonth('food', MONTH, 'INR', 300_000, NAME), // +50_000 = +20%
      ],
    })
    const cards = categorySpikeRule(model)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: `category-spike:food:INR`,
      severity: 'warning',
    })
    expect(cards[0]?.link).toBe(
      `/transactions?month=${MONTH}&categoryId=food&kind=expense`,
    )
    expect(cards[0]?.reason).toContain('last month')
  })

  test('does not fire below the ₹500 leg (≥ 20% but +₹2)', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', PREVIOUS, 'INR', 1_000, NAME),
        categoryMonth('food', MONTH, 'INR', 1_200, NAME), // +20% but only +₹2
      ],
    })
    expect(categorySpikeRule(model)).toEqual([])
  })

  test('does not fire below the 20% leg (≥ ₹500 but +5%)', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', PREVIOUS, 'INR', 1_000_000, NAME),
        categoryMonth('food', MONTH, 'INR', 1_050_000, NAME), // +₹500 but +5%
      ],
    })
    expect(categorySpikeRule(model)).toEqual([])
  })

  test('does not fire one paise below both legs', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', PREVIOUS, 'INR', 250_000, NAME),
        categoryMonth('food', MONTH, 'INR', 299_999, NAME), // +₹499.99, +19.9996%
      ],
    })
    expect(categorySpikeRule(model)).toEqual([])
  })

  test('no previous-month data → no baseline, no card', () => {
    const model = emptyModel({
      categoryMonths: [categoryMonth('food', MONTH, 'INR', 500_000, NAME)],
    })
    expect(categorySpikeRule(model)).toEqual([])
  })

  test('currencies never mix: an INR spike does not drag USD along', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', PREVIOUS, 'INR', 250_000, NAME),
        categoryMonth('food', MONTH, 'INR', 300_000, NAME),
        categoryMonth('food', PREVIOUS, 'USD', 250_000, NAME),
        categoryMonth('food', MONTH, 'USD', 260_000, NAME), // +4% in USD
      ],
    })
    const cards = categorySpikeRule(model)
    expect(cards).toHaveLength(1)
    expect(cards[0]?.body).toContain(NAME)
    expect(cards[0]?.body).toContain('₹')
  })

  test('multiple spikes sort by increase, largest first', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('small', PREVIOUS, 'INR', 250_000, 'Small'),
        categoryMonth('small', MONTH, 'INR', 300_000, 'Small'), // +₹500
        categoryMonth('big', PREVIOUS, 'INR', 250_000, 'Big'),
        categoryMonth('big', MONTH, 'INR', 1_250_000, 'Big'), // +₹10_000
      ],
    })
    const cards = categorySpikeRule(model)
    expect(cards.map((card) => card.id)).toEqual([
      'category-spike:big:INR',
      'category-spike:small:INR',
    ])
  })
})

/* --------------------------------------------------------------------- *
 * Unusually large transaction: z strictly > 3 with ≥ 5 priors
 * --------------------------------------------------------------------- */
describe('largeTransactionRule', () => {
  const stats = {
    categoryId: 'food',
    currency: 'INR',
    priorCount: 5,
    meanMinor: 100_000, // ₹1,000
    stdDevMinor: 10_000, // ₹100
  }

  test('does not fire at z = 3 exactly (strict >)', () => {
    const model = emptyModel({
      categoryStats: [stats],
      monthExpenses: [expense('t1', 'food', 130_000)], // z = 3.0
    })
    expect(largeTransactionRule(model)).toEqual([])
  })

  test('fires just above z = 3', () => {
    const model = emptyModel({
      categoryStats: [stats],
      monthExpenses: [expense('t1', 'food', 130_001)], // z = 3.0001
    })
    const cards = largeTransactionRule(model)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: 'large-transaction:t1',
      severity: 'info',
    })
    expect(cards[0]?.link).toBe(
      `/transactions?month=${MONTH}&categoryId=food&kind=expense`,
    )
  })

  test(`does not fire with ${Z_MIN_PRIOR_COUNT - 1} priors even at a huge z`, () => {
    const model = emptyModel({
      categoryStats: [{ ...stats, priorCount: 4 }],
      monthExpenses: [expense('t1', 'food', 900_000)], // z = 80
    })
    expect(largeTransactionRule(model)).toEqual([])
  })

  test('zero stddev (all priors identical): larger amount fires, equal does not', () => {
    const zeroStd = { ...stats, stdDevMinor: 0 }
    expect(
      largeTransactionRule(
        emptyModel({
          categoryStats: [zeroStd],
          monthExpenses: [expense('t1', 'food', 500_000)],
        }),
      ),
    ).toHaveLength(1)
    expect(
      largeTransactionRule(
        emptyModel({
          categoryStats: [zeroStd],
          monthExpenses: [expense('t1', 'food', 100_000)], // == mean
        }),
      ),
    ).toEqual([])
  })

  test('a category without stats and expenses outside the current month are ignored', () => {
    expect(
      largeTransactionRule(
        emptyModel({ monthExpenses: [expense('t1', 'other-cat', 900_000_000)] }),
      ),
    ).toEqual([])
  })

  test('several violations sort by amount, largest first', () => {
    const model = emptyModel({
      categoryStats: [stats],
      monthExpenses: [
        expense('smaller', 'food', 200_000), // z = 10
        expense('larger', 'food', 500_000), // z = 40
      ],
    })
    const cards = largeTransactionRule(model)
    expect(cards.map((card) => card.id)).toEqual([
      'large-transaction:larger',
      'large-transaction:smaller',
    ])
  })
})

/* --------------------------------------------------------------------- *
 * Fastest-growing categories: 3-month slope, integer-exact
 * (least squares on x = 0,1,2 gives slope = (last − first) / 2, so the
 * ₹500/month threshold is last − first ≥ 100_000 — never a float compare)
 * --------------------------------------------------------------------- */
describe('fastestGrowingRule', () => {
  const NAME = 'Food & Dining'

  function months(...amounts: [string, number][]): RuleCategoryMonth[] {
    return amounts.map(([month, amountMinor]) =>
      categoryMonth('food', month, 'INR', amountMinor, NAME),
    )
  }

  test('fires at exactly ₹500/month growth (last − first = 100_000)', () => {
    const model = emptyModel({
      categoryMonths: months(['2026-05', 100_000], ['2026-06', 150_000], [MONTH, 200_000]),
    })
    const cards = fastestGrowingRule(model)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: RULE_IDS.fastestGrowing,
      severity: 'info',
    })
    expect(cards[0]?.body).toContain(NAME)
  })

  test('does not fire one paise below the threshold', () => {
    const model = emptyModel({
      categoryMonths: months(['2026-05', 100_000], ['2026-06', 150_000], [MONTH, 199_999]),
    })
    expect(fastestGrowingRule(model)).toEqual([])
  })

  test('a category absent in the first month is not "growing"', () => {
    const model = emptyModel({
      categoryMonths: months(['2026-05', 0], ['2026-06', 0], [MONTH, 300_000]),
    })
    expect(fastestGrowingRule(model)).toEqual([])
  })

  test('a tiny category below the ₹1,500 three-month total is ignored', () => {
    const model = emptyModel({
      categoryMonths: months(['2026-05', 1], ['2026-06', 0], [MONTH, 100_001]),
    })
    expect(fastestGrowingRule(model)).toEqual([])
  })

  test('a shrinking category never fires', () => {
    const model = emptyModel({
      categoryMonths: months(['2026-05', 300_000], ['2026-06', 200_000], [MONTH, 100_000]),
    })
    expect(fastestGrowingRule(model)).toEqual([])
  })

  test('lists at most three categories, steepest slope first', () => {
    const slopes = [
      { id: 'alpha', name: 'Alpha', amounts: [100_000, 150_000, 200_000] }, // +₹500/mo — 4th
      { id: 'beta', name: 'Beta', amounts: [100_000, 250_000, 400_000] }, // +₹1,500/mo
      { id: 'charlie', name: 'Charlie', amounts: [100_000, 100_000, 100_000] }, // flat — out
      { id: 'delta', name: 'Delta', amounts: [500_000, 550_000, 700_000] }, // +₹1,000/mo
      { id: 'echo', name: 'Echo', amounts: [100_000, 350_000, 600_000] }, // +₹2,500/mo
    ]
    const model = emptyModel({
      categoryMonths: slopes.flatMap(({ id, name, amounts }) =>
        amounts.map((amountMinor, index) =>
          categoryMonth(
            id,
            ['2026-05', '2026-06', MONTH][index] ?? MONTH,
            'INR',
            amountMinor,
            name,
          ),
        ),
      ),
    })
    const cards = fastestGrowingRule(model)
    expect(cards).toHaveLength(1)
    const body = cards[0]?.body ?? ''
    // Echo, Beta, Delta qualify (Alpha is 4th and capped away; Charlie is flat).
    expect(body.indexOf('Echo')).toBeGreaterThan(-1)
    expect(body.indexOf('Echo')).toBeLessThan(body.indexOf('Beta'))
    expect(body.indexOf('Beta')).toBeLessThan(body.indexOf('Delta'))
    expect(body).not.toContain('Alpha')
  })
})

/* --------------------------------------------------------------------- *
 * Savings-rate drop: ≥ 1000 bps (10 pp) vs the trailing 3-month average,
 * computed in rounded basis points so the boundary is integer-exact
 * --------------------------------------------------------------------- */
describe('savingsRateDropRule', () => {
  const INCOME = 200_000
  /** Trailing 3 months at a 50% savings rate (5000 bps). */
  const trailing = [1, 2, 3].map((n) => ({
    month: `2026-0${n}`,
    income: [{ currency: 'INR', amountMinor: INCOME }],
    expenses: [{ currency: 'INR', amountMinor: 100_000 }],
  }))
  test('fires at exactly a 10-point drop (5000 → 4000 bps)', () => {
    const model = emptyModel({
      trailingTotals: trailing,
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [{ currency: 'INR', amountMinor: 120_000 }], // 40%
      },
    })
    const cards = savingsRateDropRule(model)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: `savings-rate-drop:INR`,
      severity: 'warning',
    })
    expect(cards[0]?.link).toBe(`/transactions?month=${MONTH}&kind=expense`)
  })

  test('does not fire below the drop threshold (5000 → 4500 bps)', () => {
    const model = emptyModel({
      trailingTotals: trailing,
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [{ currency: 'INR', amountMinor: 110_000 }], // 45%
      },
    })
    expect(savingsRateDropRule(model)).toEqual([])
  })

  test('no income this month → no rate, no card', () => {
    const model = emptyModel({
      trailingTotals: trailing,
      currentTotals: {
        month: MONTH,
        income: [],
        expenses: [{ currency: 'INR', amountMinor: 120_000 }],
      },
    })
    expect(savingsRateDropRule(model)).toEqual([])
  })

  test('fewer than two trailing months with income → not enough history', () => {
    const model = emptyModel({
      trailingTotals: [trailing[0] ?? { month: '2026-01', income: [], expenses: [] }],
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [],
      },
    })
    expect(savingsRateDropRule(model)).toEqual([])
  })

  test('currencies are evaluated separately', () => {
    const model = emptyModel({
      trailingTotals: trailing.map((month) => ({
        ...month,
        income: [
          ...month.income,
          { currency: 'USD', amountMinor: INCOME },
        ],
        expenses: [
          ...month.expenses,
          { currency: 'USD', amountMinor: 100_000 },
        ],
      })),
      currentTotals: {
        month: MONTH,
        income: [
          { currency: 'INR', amountMinor: INCOME },
          { currency: 'USD', amountMinor: INCOME },
        ],
        expenses: [
          { currency: 'INR', amountMinor: 120_000 }, // INR drops 10 pp
          { currency: 'USD', amountMinor: 110_000 }, // USD drops 5 pp
        ],
      },
    })
    const cards = savingsRateDropRule(model)
    expect(cards.map((card) => card.id)).toEqual(['savings-rate-drop:INR'])
  })
})

/* --------------------------------------------------------------------- *
 * The runner: composition, deterministic order, cap
 * --------------------------------------------------------------------- */

/** Income ₹2,000; trailing 3 months at a 50% savings rate (5000 bps). */
const INCOME = 200_000
const trailing = [1, 2, 3].map((n) => ({
  month: `2026-0${n}`,
  income: [{ currency: 'INR', amountMinor: INCOME }],
  expenses: [{ currency: 'INR', amountMinor: 100_000 }],
}))

describe('runInsightRules', () => {
  test('an empty month produces no cards', () => {
    expect(runInsightRules(emptyModel())).toEqual([])
  })

  test('runs every rule in a stable order: spike, large, growing, savings', () => {
    const model = emptyModel({
      categoryMonths: [
        categoryMonth('food', '2026-05', 'INR', 100_000, 'Food'),
        categoryMonth('food', PREVIOUS, 'INR', 250_000, 'Food'),
        categoryMonth('food', MONTH, 'INR', 300_000, 'Food'), // spike + slope
      ],
      categoryStats: [
        { categoryId: 'food', currency: 'INR', priorCount: 5, meanMinor: 100_000, stdDevMinor: 10_000 },
      ],
      monthExpenses: [expense('t1', 'food', 500_000)], // large (z = 40)
      trailingTotals: trailing,
      currentTotals: {
        month: MONTH,
        income: [{ currency: 'INR', amountMinor: INCOME }],
        expenses: [{ currency: 'INR', amountMinor: 120_000 }], // savings drop
      },
    })
    const ids = runInsightRules(model).map((card) => card.id)
    expect(ids).toEqual([
      'category-spike:food:INR',
      'large-transaction:t1',
      RULE_IDS.fastestGrowing,
      'savings-rate-drop:INR',
    ])
  })

  test('caps the card list at MAX_CARDS', () => {
    const categoryMonths: RuleCategoryMonth[] = []
    for (let i = 0; i < 20; i++) {
      // 20 distinct spiking categories (prev ₹25,000 → ₹30,000 = +20%, +₹500)
      categoryMonths.push(categoryMonth(`cat${i}`, PREVIOUS, 'INR', 2_500_000, `Cat ${i}`))
      categoryMonths.push(categoryMonth(`cat${i}`, MONTH, 'INR', 3_000_000, `Cat ${i}`))
    }
    const cards = runInsightRules(emptyModel({ categoryMonths }))
    expect(cards).toHaveLength(MAX_CARDS)
  })
})
