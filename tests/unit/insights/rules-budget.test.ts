/**
 * Budget insight rule (Phase 6, AC8.4 as amended by FIN-02): fires at
 * exactly 80 % (warning) and above 100 % (critical), not below. A budget
 * used to exactly 100 % is AT LIMIT — an informational card for a
 * discretionary category, and no card at all for a fixed commitment that
 * was simply paid in full. Pure fixtures, no database — the same style as
 * rules.test.ts.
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
  categoryIsFixed = false,
  overrides: Partial<RuleBudget> = {},
): RuleBudget {
  return {
    categoryId,
    categoryName: categoryId === 'food' ? 'Food & Dining' : categoryId,
    currency,
    budgetMinor,
    spentMinor,
    categoryIsFixed,
    periodKind: 'monthly',
    carryInMinor: 0,
    ...overrides,
  }
}

describe('budget rule thresholds contract', () => {
  test('the shared constants keep their documented values', () => {
    expect(RULE_IDS.budget).toBe('budget-warning')
    expect(BUDGET_WARNING_NUMERATOR).toBe(4)
    expect(BUDGET_WARNING_DENOMINATOR).toBe(5)
    // The rule and the budgets page share ONE implementation.
    expect(budgetStatus(80_000, 100_000)).toBe('warning')
    expect(budgetStatus(100_000, 100_000)).toBe('at_limit')
    expect(budgetStatus(100_001, 100_000)).toBe('over')
  })
})

describe('budgetWarningRule: the full table (fixed and not fixed × four states)', () => {
  const cases = [
    { name: 'under 80 %', spentMinor: 79_990, severity: 'none' },
    { name: 'at 80 %', spentMinor: 80_000, severity: 'warning' },
    { name: 'at 99.99 %', spentMinor: 99_990, severity: 'warning' },
    { name: 'above 100 %', spentMinor: 100_001, severity: 'critical' },
  ] as const

  for (const categoryIsFixed of [false, true]) {
    test.each(cases)(
      `$name → $severity (fixed: ${String(categoryIsFixed)})`,
      ({ spentMinor, severity }) => {
        const cards = budgetWarningRule(
          emptyModel({
            budgets: [
              budget('food', spentMinor, 100_000, 'INR', categoryIsFixed),
            ],
          }),
        )
        expect(cards.map((card) => card.severity)).toEqual(
          severity === 'none' ? [] : [severity],
        )
      },
    )
  }

  test('exactly 100 % on a discretionary category is an informational card', () => {
    const cards = budgetWarningRule(
      emptyModel({ budgets: [budget('food', 100_000)] }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: 'budget-warning:food:INR',
      severity: 'info',
      title: 'Food & Dining budget fully used',
      link: `/budgets?month=${MONTH}`,
    })
    expect(cards[0]?.body).toBe(
      "You've spent ₹1,000.00 of your ₹1,000.00 Food & Dining budget — exactly at the limit, not over it. Anything more is an overrun.",
    )
  })

  test('exactly 100 % on a fixed commitment raises no card: it was paid in full', () => {
    expect(
      budgetWarningRule(
        emptyModel({
          budgets: [budget('food', 100_000, 100_000, 'INR', true)],
        }),
      ),
    ).toHaveLength(0)
  })

  test('a fixed commitment that OVERRUNS its limit still gets the critical card', () => {
    const cards = budgetWarningRule(
      emptyModel({ budgets: [budget('food', 120_000, 100_000, 'INR', true)] }),
    )
    expect(cards.map((card) => card.severity)).toEqual(['critical'])
  })
})

describe('budgetWarningRule: card shape and order', () => {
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

  test('above 100 % fires a critical card with the overrun', () => {
    const cards = budgetWarningRule(
      emptyModel({ budgets: [budget('food', 120_000)] }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: 'budget-warning:food:INR',
      severity: 'critical',
      title: 'Food & Dining budget exceeded',
    })
    expect(cards[0]?.body).toContain('₹200.00 over')
  })

  test('every card explains the rule without assuming a monthly budget', () => {
    for (const spentMinor of [80_000, 100_000, 120_000]) {
      const [card] = budgetWarningRule(
        emptyModel({ budgets: [budget('food', spentMinor)] }),
      )
      expect(card?.reason).toContain('80%')
      expect(card?.reason).not.toContain('monthly budget')
    }
  })

  test('one category can breach in two currencies with distinct ids', () => {
    // INR is over (120 %), USD is at 90 % (warning).
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [
          budget('food', 120_000),
          budget('food', 900_000, 1_000_000, 'USD'),
        ],
      }),
    )
    // The overrun leads; the warning follows by severity.
    expect(cards.map((card) => card.id)).toEqual([
      'budget-warning:food:INR',
      'budget-warning:food:USD',
    ])
    expect(cards[0]?.severity).toBe('critical')
    expect(cards[1]?.severity).toBe('warning')
  })

  test('overruns lead, then warnings by spend, then the at-limit note', () => {
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [
          budget('warn', 80_000),
          budget('limit', 100_000),
          budget('over', 120_000),
          budget('warnHi', 90_000),
          budget('calm', 10_000),
        ],
      }),
    )
    expect(cards.map((card) => [card.id, card.severity])).toEqual([
      ['budget-warning:over:INR', 'critical'],
      ['budget-warning:warnHi:INR', 'warning'],
      ['budget-warning:warn:INR', 'warning'],
      ['budget-warning:limit:INR', 'info'],
    ])
  })

  test('order follows urgency, not budget size: a big warning never sinks below a small at-limit note', () => {
    // Raw spend would interleave these (800,000 warning > 100,000 at limit
    // > 45,000 warning); severity keeps every warning above the note.
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [
          budget('smallLimit', 100_000, 100_000), // ₹1,000 at its limit
          budget('smallWarn', 45_000, 50_000), // ₹500 at 90 %
          budget('bigWarn', 800_000, 1_000_000), // ₹10,000 at 80 %
          budget('tinyOver', 1_200, 1_000), // ₹10 over by ₹2
        ],
      }),
    )
    expect(cards.map((card) => [card.id, card.severity])).toEqual([
      ['budget-warning:tinyOver:INR', 'critical'],
      ['budget-warning:bigWarn:INR', 'warning'],
      ['budget-warning:smallWarn:INR', 'warning'],
      ['budget-warning:smallLimit:INR', 'info'],
    ])
  })

  test('runInsightRules includes the rule after spikes', () => {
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
    expect(
      all
        .filter((card) => card.id.startsWith(RULE_IDS.budget))
        .map((card) => card.id),
    ).toEqual(['budget-warning:over:INR', 'budget-warning:warn:INR'])
  })
})

describe('budgetWarningRule: period-aware copy (BUD-01, plan §Readers)', () => {
  test('a rollover month names the carried-in part of the allowance', () => {
    // The roadmap's carry fixture: ₹10,000 carried + ₹5,000 base = a
    // ₹15,000.00 allowance; ₹12,000.00 spent is exactly 80 % → warning.
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [
          budget('travel', 1_200_000, 1_500_000, 'INR', false, {
            periodKind: 'rollover',
            carryInMinor: 1_000_000,
          }),
        ],
      }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      id: 'budget-warning:travel:INR',
      severity: 'warning',
      title: 'travel budget reached 80%',
    })
    expect(cards[0]?.body).toBe(
      "You've spent ₹12,000.00 of your ₹15,000.00 travel budget allowance (₹10,000.00 carried in) — ₹3,000.00 left.",
    )
  })

  test('a rollover overrun is measured against the allowance, carry named', () => {
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [
          budget('travel', 1_600_000, 1_500_000, 'INR', false, {
            periodKind: 'rollover',
            carryInMinor: 1_000_000,
          }),
        ],
      }),
    )
    expect(cards[0]?.severity).toBe('critical')
    expect(cards[0]?.body).toBe(
      "You've spent ₹16,000.00 of your ₹15,000.00 travel budget allowance (₹10,000.00 carried in) — ₹1,000.00 over.",
    )
  })

  test('a rollover month with zero carry-in reads as a plain allowance (like the strip)', () => {
    // ₹10,000.00 of a ₹12,000.00 allowance (no carry) = above 80 % →
    // warning, and the sentence carries no "(₹0.00 carried in)" part.
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [
          budget('travel', 1_000_000, 1_200_000, 'INR', false, {
            periodKind: 'rollover',
            carryInMinor: 0,
          }),
        ],
      }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]?.body).toBe(
      "You've spent ₹10,000.00 of your ₹12,000.00 travel budget allowance — ₹2,000.00 left.",
    )
  })

  test('an annual budget frames spend as year to date', () => {
    // ₹48,000.00 of the ₹60,000.00 year limit = exactly 80 % → warning.
    const cards = budgetWarningRule(
      emptyModel({
        budgets: [
          budget('travel', 4_800_000, 6_000_000, 'INR', false, {
            periodKind: 'annual',
          }),
        ],
      }),
    )
    expect(cards).toHaveLength(1)
    expect(cards[0]?.severity).toBe('warning')
    expect(cards[0]?.body).toBe(
      "You've spent ₹48,000.00 of your ₹60,000.00 travel annual budget, year to date — ₹12,000.00 left.",
    )
  })

  test('monthly copy stays byte-identical to the pre-BUD-01 text', () => {
    const cards = budgetWarningRule(
      emptyModel({ budgets: [budget('food', 80_000)] }),
    )
    expect(cards[0]?.body).toBe(
      "You've spent ₹800.00 of your ₹1,000.00 Food & Dining budget — ₹200.00 left this month.",
    )
  })
})
