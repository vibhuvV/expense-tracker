/**
 * Budget-warning insight rule (Phase 6, AC8.4 — the card Phase 5's runner
 * anticipated): fires at exactly 80 % (warning) and exactly 100 %
 * (critical), not below; the card shape, id and link follow the other
 * rules. Pure fixtures, no database — the same style as rules.test.ts.
 */
import { describe, expect, test } from 'vitest'

import {
  BUDGET_WARNING_DENOMINATOR,
  BUDGET_WARNING_NUMERATOR,
  RULE_IDS,
} from '../../../src/features/insights/rules/thresholds'
import { budgetWarningRule } from '../../../src/features/insights/rules/budget-warning'
import { runInsightRules } from '../../../src/features/insights/rules/run'
import { budgetStatus } from '../../../src/features/budgets/status'
import type {
  InsightsReadModel,
  RuleBudget,
} from '../../../src/features/insights/schema'

const MONTH = '2026-07'
const PREVIOUS = '2026-06'

function emptyModel(
  overrides: Partial<InsightsReadModel> = {},
): InsightsReadModel {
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

function budget(
  categoryId: string,
  spentMinor: number,
  budgetMinor = 100_000,
  currency = 'INR',
): RuleBudget {
  return {
    categoryId,
    categoryName: categoryId === 'food' ? 'Food & Dining' : categoryId,
    currency,
    budgetMinor,
    spentMinor,
  }
}

describe('budget rule thresholds contract', () => {
  test('the shared constants keep their documented values', () => {
    expect(RULE_IDS.budget).toBe('budget-warning')
    expect(BUDGET_WARNING_NUMERATOR).toBe(4)
    expect(BUDGET_WARNING_DENOMINATOR).toBe(5)
    // The rule and the budgets page share ONE implementation.
    expect(budgetStatus(80_000, 100_000)).toBe('warning')
    expect(budgetStatus(100_000, 100_000)).toBe('over')
  })
})

describe('budgetWarningRule: fires at the exact boundaries', () => {
  test('exactly 80 % fires a warning card', () => {
    const cards = budgetWarningRule(
      emptyModel({ budgets: [budget('food', 80_000)] }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: 'budget-warning:food:INR',
      severity: 'warning',
      title: 'Food & Dining budget reached 80%',
      link: `/budgets?month=${MONTH}`,
    })
    expect(cards[0]?.body).toContain('₹800.00')
    expect(cards[0]?.reason).toContain('80%')
  })

  test('79.99 % fires nothing', () => {
    expect(
      budgetWarningRule(emptyModel({ budgets: [budget('food', 79_990)] })),
    ).toHaveLength(0)
  })

  test('exactly 100 % fires a critical card', () => {
    const cards = budgetWarningRule(
      emptyModel({ budgets: [budget('food', 100_000)] }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: 'budget-warning:food:INR',
      severity: 'critical',
      title: 'Food & Dining budget exceeded',
    })
    expect(cards[0]?.body).toContain('₹0.00')
  })

  test('99.99 % stays a warning', () => {
    const cards = budgetWarningRule(
      emptyModel({ budgets: [budget('food', 99_990)] }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]?.severity).toBe('warning')
  })

  test('a category under 80 % produces no card', () => {
    expect(
      budgetWarningRule(emptyModel({ budgets: [budget('food', 0)] })),
    ).toHaveLength(0)
  })

  test('one category can breach in two currencies with distinct ids', () => {
    // INR is over (100 %), USD is at 90 % (warning).
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [budget('food', 100_000), budget('food', 900_000, 1_000_000, 'USD')],
      }),
    )
    // Over budgets lead; within a state the higher spend does.
    expect(cards.map((card) => card.id)).toEqual([
      'budget-warning:food:INR',
      'budget-warning:food:USD',
    ])
    expect(cards[0]?.severity).toBe('critical')
    expect(cards[1]?.severity).toBe('warning')
  })

  test('over budgets sort before warnings; runInsightRules includes the rule', () => {
    const model = emptyModel({
      budgets: [
        budget('warn', 80_000),
        budget('over', 120_000),
        budget('calm', 10_000),
      ],
      categoryMonths: [
        // A spike elsewhere proves the runner order keeps spikes first.
        {
          categoryId: 'x',
          categoryName: 'X',
          month: PREVIOUS,
          currency: 'INR',
          amountMinor: 250_000,
        },
        {
          categoryId: 'x',
          categoryName: 'X',
          month: MONTH,
          currency: 'INR',
          amountMinor: 300_000,
        },
      ],
    })
    const all = runInsightRules(model)
    expect(all[0]?.id).toBe('category-spike:x:INR')
    const budgetCards = budgetWarningRule(model)
    expect(budgetCards.map((card) => card.id)).toEqual([
      'budget-warning:over:INR',
      'budget-warning:warn:INR',
    ])
    expect(
      all.filter((card) => card.id.startsWith(RULE_IDS.budget)).length,
    ).toBe(2)
  })
})
