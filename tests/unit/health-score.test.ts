/**
 * Health-score pure core (task 8.4, AC16.1–AC16.3, Architecture §8) —
 * boundary-first tests. The score is a pure function over an assembled
 * input DTO, so every threshold leg is pinned integer-exactly:
 *
 * - savings rate (40): window-aggregate rate ≥ 20% → full, ≤ 0% → 0,
 *   linear between; fewer than 6 active months or no income → neutral.
 * - budget discipline (20): ok or at-limit full / warning half / over
 *   zero per category (AC16.4 — paid exactly to the limit is not a
 *   failure); no budgets at all → neutral ("needs a budget").
 * - fixed-cost burden (15): fixed ÷ average income ≤ 50% → full,
 *   ≥ 80% → 0, linear; same missing-data gate as the savings rate.
 * - subscription load (10): monthly-equivalent recurring-expense cost
 *   ÷ average income ≤ 10% → full, ≥ 25% → 0, linear; frequency
 *   conversions proven exactly.
 * - net-worth momentum (15): latest vs six months back, ≥ +5% → full,
 *   ≤ −5% → 0, linear; fewer than 2 points → neutral.
 *
 * The uniform neutrality rule is asserted exactly: neutral = half the
 * component's points, flagged, with a reason; a fresh user scores exactly
 * 20 + 10 + 7.5 + 5 + 7.5 = 50.
 */
import { describe, expect, test } from 'vitest'

import {
  healthScoreDto,
  healthScoreInputDto,
  type HealthScoreInput,
} from '../../src/features/health-score/schema'
import {
  computeHealthScore,
  HEALTH_SCORE,
  monthlyEquivalentMinor,
} from '../../src/features/health-score/score'

const MONTH = '2026-07'
const WINDOW = [
  '2026-01',
  '2026-02',
  '2026-03',
  '2026-04',
  '2026-05',
  '2026-06',
]

/** An empty-but-wellformed input: no data anywhere (the fresh-user shape). */
function makeInput(
  overrides: Partial<HealthScoreInput> = {},
): HealthScoreInput {
  return {
    month: MONTH,
    months: WINDOW.map((month) => ({
      month,
      incomeMinor: 0,
      expenseMinor: 0,
    })),
    fixedCostMinor: 0,
    budgets: [],
    rules: [],
    netWorth: [],
    ...overrides,
  }
}

/** Marks the first `active` window months with the given monthly totals. */
function withMonths(
  active: number,
  incomeMinor: number,
  expenseMinor: number,
): Array<{ month: string; incomeMinor: number; expenseMinor: number }> {
  return WINDOW.map((month, index) => ({
    month,
    incomeMinor: index < active ? incomeMinor : 0,
    expenseMinor: index < active ? expenseMinor : 0,
  }))
}

function componentById(
  result: ReturnType<typeof computeHealthScore>,
  id: string,
) {
  const found = result.components.find((component) => component.id === id)
  if (!found) throw new Error(`component ${id} missing from the DTO`)
  return found
}

/** makeInput with overrides applied on top of an existing input. */
function withInput(
  base: HealthScoreInput,
  overrides: Partial<HealthScoreInput>,
): HealthScoreInput {
  return { ...base, ...overrides }
}

/* --------------------------------------------------------------------- *
 * Contract: constants, ids, window size — AC16.3 (one documented file)
 * --------------------------------------------------------------------- */
describe('contract', () => {
  test('the five published weights sum to 100', () => {
    const weights = Object.values(HEALTH_SCORE.components).map(
      (component) => component.maxPoints,
    )
    expect(weights).toEqual([40, 20, 15, 10, 15])
    expect(weights.reduce((sum, weight) => sum + weight, 0)).toBe(100)
  })

  test('the input schema pins the six-complete-month window', () => {
    expect(healthScoreInputDto.safeParse(makeInput()).success).toBe(true)
    expect(
      healthScoreInputDto.safeParse({
        ...makeInput(),
        months: makeInput().months.slice(0, 5),
      }).success,
    ).toBe(false)
    expect(
      healthScoreInputDto.safeParse({
        ...makeInput(),
        months: [
          ...makeInput().months,
          { month: '2026-07', incomeMinor: 0, expenseMinor: 0 },
        ],
      }).success,
    ).toBe(false)
  })

  test('a five-month window is rejected', () => {
    const five = makeInput()
    five.months = five.months.slice(0, 5)
    expect(healthScoreInputDto.safeParse(five).success).toBe(false)
  })

  test('amounts must be safe integers', () => {
    const bad = makeInput({ fixedCostMinor: 1.5 })
    expect(healthScoreInputDto.safeParse(bad).success).toBe(false)
  })
})

/* --------------------------------------------------------------------- *
 * Savings rate (40) — window-aggregate rate, integer-exact legs
 * --------------------------------------------------------------------- */
describe('savings rate', () => {
  test('counts months with net refunds or fully refunded spending as activity', () => {
    const months = withMonths(4, 100_000, 90_000)
    const score = computeHealthScore(
      makeInput({
        months: [
          ...months.slice(0, 4),
          { month: '2026-05', incomeMinor: 0, expenseMinor: -40_000 },
          {
            month: '2026-06',
            incomeMinor: 0,
            expenseMinor: 0,
            hasExpenses: true,
          },
        ],
      }),
    )
    expect(componentById(score, 'savings-rate')).toMatchObject({
      neutral: false,
      points: 40,
    })
  })
  // Income ₹6,000 total (100000×6), expenses tuned per leg.
  const INCOME = 100_000

  test('exactly 20% earns the full 40', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, INCOME, 80_000) }),
    )
    const component = componentById(result, 'savings-rate')
    expect(component.points).toBe(40)
    expect(component.maxPoints).toBe(40)
    expect(component.neutral).toBe(false)
    expect(component.status).toBe('ok')
  })

  test('just above 20% earns the full 40', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, INCOME, 79_999) }),
    )
    expect(componentById(result, 'savings-rate').points).toBe(40)
  })

  test('just below 20% stays below full (exact rational, not rounded)', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, INCOME, 80_001) }),
    )
    const component = componentById(result, 'savings-rate')
    expect(component.points).toBeLessThan(40)
    // 2,00,000 − 4,80,006 = 1,19,994 saved of ₹6,000 income → 39.998
    expect(component.points).toBeCloseTo(39.998, 4)
    expect(component.status).toBe('ok')
  })

  test('10% is linearly halfway (20 points)', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, INCOME, 90_000) }),
    )
    expect(componentById(result, 'savings-rate').points).toBe(20)
  })

  test('exactly 0% earns zero', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, INCOME, INCOME) }),
    )
    const component = componentById(result, 'savings-rate')
    expect(component.points).toBe(0)
    expect(component.status).toBe('low')
  })

  test('below 0% (spending more than income) earns zero', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, INCOME, INCOME + 1) }),
    )
    expect(componentById(result, 'savings-rate').points).toBe(0)
  })

  test('fewer than six active months is neutral with the missing count', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(4, INCOME, 10_000) }),
    )
    const component = componentById(result, 'savings-rate')
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(20)
    expect(component.status).toBe('neutral')
    expect(component.reason).toContain('Needs 2 more months of data')
  })

  test('a single active month says five more months are needed', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(1, INCOME, 10_000) }),
    )
    expect(componentById(result, 'savings-rate').reason).toContain(
      'Needs 5 more months of data',
    )
  })

  test('six active months with zero income is neutral (needs income)', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, 0, 50_000) }),
    )
    const component = componentById(result, 'savings-rate')
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(20)
    expect(component.reason).toContain('income')
  })

  test('shows its window inputs (AC16.1)', () => {
    const result = computeHealthScore(
      makeInput({ months: withMonths(6, INCOME, 80_000) }),
    )
    const values = componentById(result, 'savings-rate').inputs
    expect(values.length).toBeGreaterThanOrEqual(3)
    // 1,20,000 saved of ₹6,000 income over the window = 20.0%
    expect(values.at(-1)?.value).toBe('20.0%')
  })

  test('one zero-income (but active) month: the WINDOW aggregate, not a mean of rates', () => {
    // Five months at 50% and one month with income 0 / expense ₹2,000.
    // Mean-of-monthly-rates would see 50% (the zero-income month has no
    // rate) and award the full 40. The window aggregate is honest:
    // income 5,00,000, expenses 4,50,000 → savings 50,000 → 10% → 20 pts.
    const months = withMonths(5, INCOME, 50_000)
    months[5] = {
      month: WINDOW[5] ?? '2026-06',
      incomeMinor: 0,
      expenseMinor: 200_000,
    }
    const component = componentById(
      computeHealthScore(makeInput({ months })),
      'savings-rate',
    )
    expect(component.neutral).toBe(false) // six active months, income > 0
    expect(component.points).toBe(20)
    expect(component.inputs.at(-1)?.value).toBe('10.0%')
  })
})

/* --------------------------------------------------------------------- *
 * Budget discipline (20) — full/half/zero per budgeted category
 * --------------------------------------------------------------------- */
describe('budget discipline', () => {
  type BudgetStatus = HealthScoreInput['budgets'][number]['status']
  function budgets(statuses: BudgetStatus[]): HealthScoreInput['budgets'] {
    return statuses.map((status, index) => ({
      categoryId: `cat-${index}`,
      categoryName: `Category ${index}`,
      status,
    }))
  }

  test('one ok budget earns the full 20', () => {
    const component = componentById(
      computeHealthScore(makeInput({ budgets: budgets(['ok']) })),
      'budget-discipline',
    )
    expect(component.points).toBe(20)
    expect(component.neutral).toBe(false)
    expect(component.status).toBe('ok')
  })

  test('a warning earns exactly half', () => {
    expect(
      componentById(
        computeHealthScore(makeInput({ budgets: budgets(['warning']) })),
        'budget-discipline',
      ).points,
    ).toBe(10)
  })

  test('an over budget earns zero', () => {
    expect(
      componentById(
        computeHealthScore(makeInput({ budgets: budgets(['over']) })),
        'budget-discipline',
      ).points,
    ).toBe(0)
  })

  test('ok + over shares out to exactly half', () => {
    expect(
      componentById(
        computeHealthScore(makeInput({ budgets: budgets(['ok', 'over']) })),
        'budget-discipline',
      ).points,
    ).toBe(10)
  })

  test('three ok and one warning is 17.5 of 20', () => {
    expect(
      componentById(
        computeHealthScore(
          makeInput({ budgets: budgets(['ok', 'ok', 'ok', 'warning']) }),
        ),
        'budget-discipline',
      ).points,
    ).toBe(17.5)
  })

  test('a budget used exactly to its limit earns the full 20 (AC16.4)', () => {
    const component = componentById(
      computeHealthScore(makeInput({ budgets: budgets(['at_limit']) })),
      'budget-discipline',
    )
    expect(component.points).toBe(20)
    expect(component.neutral).toBe(false)
    expect(component.status).toBe('ok')
  })

  test('at limit counts with ok, not with over', () => {
    const points = (statuses: BudgetStatus[]) =>
      componentById(
        computeHealthScore(makeInput({ budgets: budgets(statuses) })),
        'budget-discipline',
      ).points
    expect(points(['at_limit', 'over'])).toBe(10)
    expect(points(['at_limit', 'warning'])).toBe(15)
    expect(points(['ok', 'at_limit', 'warning', 'over'])).toBe(12.5)
  })

  test('an at-limit budget is counted in the inputs and explained in the reason', () => {
    const component = componentById(
      computeHealthScore(
        makeInput({ budgets: budgets(['ok', 'at_limit', 'warning']) }),
      ),
      'budget-discipline',
    )
    expect(component.inputs).toEqual([
      { label: 'Budgets on track', value: '2' }, // ok + at limit
      { label: 'At limit', value: '1' },
      { label: 'Budgets in warning', value: '1' },
      { label: 'Over budget', value: '0' },
    ])
    expect(component.reason).toBe(
      '2 of 3 budgets on track, 1 in warning — each on-track budget earns full credit, a warning half, an over budget none. A budget used exactly to its limit counts as on track.',
    )
  })

  test('without an at-limit budget the reason and inputs are unchanged apart from the new row', () => {
    const component = componentById(
      computeHealthScore(makeInput({ budgets: budgets(['ok', 'over']) })),
      'budget-discipline',
    )
    expect(component.reason).toBe(
      '1 of 2 budgets on track, 1 over budget — each on-track budget earns full credit, a warning half, an over budget none.',
    )
    expect(component.inputs).toEqual([
      { label: 'Budgets on track', value: '1' },
      { label: 'At limit', value: '0' },
      { label: 'Budgets in warning', value: '0' },
      { label: 'Over budget', value: '1' },
    ])
  })

  test('no budgets at all is neutral ("needs a budget")', () => {
    const component = componentById(
      computeHealthScore(makeInput()),
      'budget-discipline',
    )
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(10)
    expect(component.status).toBe('neutral')
    expect(component.reason).toContain('budget')
  })

  test('counts its statuses as inputs (AC16.1)', () => {
    const inputs = componentById(
      computeHealthScore(makeInput({ budgets: budgets(['ok', 'over']) })),
      'budget-discipline',
    ).inputs
    expect(inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Budgets on track', value: '1' }),
        expect.objectContaining({ label: 'Over budget', value: '1' }),
      ]),
    )
  })
})

/* --------------------------------------------------------------------- *
 * Fixed-cost burden (15) — fixed ÷ average income, legs at 50% / 80%
 * --------------------------------------------------------------------- */
describe('fixed-cost burden', () => {
  // Six income months of ₹1,000 → window total 600000, average ₹1,000.
  const base = makeInput({ months: withMonths(6, 100_000, 40_000) })

  test('exactly 50% of average income earns the full 15', () => {
    const component = componentById(
      computeHealthScore(withInput(base, { fixedCostMinor: 50_000 })),
      'fixed-cost-burden',
    )
    expect(component.points).toBe(15)
    expect(component.status).toBe('ok')
  })

  test('just below 50% keeps the full 15 (cross-multiplied leg)', () => {
    const component = componentById(
      computeHealthScore(withInput(base, { fixedCostMinor: 49_999 })),
      'fixed-cost-burden',
    )
    expect(component.points).toBe(15)
  })

  test('just above 50% drops below full', () => {
    const component = componentById(
      computeHealthScore(withInput(base, { fixedCostMinor: 50_001 })),
      'fixed-cost-burden',
    )
    expect(component.points).toBeLessThan(15)
    expect(component.points).toBeCloseTo(14.9995, 4)
  })

  test('65% is linearly halfway (7.5 points)', () => {
    expect(
      componentById(
        computeHealthScore(withInput(base, { fixedCostMinor: 65_000 })),
        'fixed-cost-burden',
      ).points,
    ).toBe(7.5)
  })

  test('exactly 80% earns zero', () => {
    const component = componentById(
      computeHealthScore(withInput(base, { fixedCostMinor: 80_000 })),
      'fixed-cost-burden',
    )
    expect(component.points).toBe(0)
    expect(component.status).toBe('low')
  })

  test('just below 80% stays above zero', () => {
    const component = componentById(
      computeHealthScore(withInput(base, { fixedCostMinor: 79_999 })),
      'fixed-cost-burden',
    )
    expect(component.points).toBeGreaterThan(0)
    expect(component.points).toBeCloseTo(0.0005, 6)
  })

  test('an incomplete window is neutral', () => {
    const component = componentById(
      computeHealthScore(
        makeInput({
          months: withMonths(2, 100_000, 40_000),
          fixedCostMinor: 50_000,
        }),
      ),
      'fixed-cost-burden',
    )
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(7.5)
    expect(component.reason).toContain('Needs 4 more months of data')
  })

  test('zero window income is neutral', () => {
    const component = componentById(
      computeHealthScore(
        makeInput({ months: withMonths(6, 0, 40_000), fixedCostMinor: 50_000 }),
      ),
      'fixed-cost-burden',
    )
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(7.5)
    expect(component.reason).toContain('income')
  })

  test('shows fixed cost, average income and share (AC16.1)', () => {
    const inputs = componentById(
      computeHealthScore(withInput(base, { fixedCostMinor: 50_000 })),
      'fixed-cost-burden',
    ).inputs
    expect(inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Fixed costs this month' }),
        expect.objectContaining({ label: 'Average monthly income (6 months)' }),
        expect.objectContaining({ label: 'Fixed-cost share', value: '50.0%' }),
      ]),
    )
  })
})

/* --------------------------------------------------------------------- *
 * Subscription load (10) — monthly-equivalent cost ÷ average income
 * --------------------------------------------------------------------- */
describe('subscription load', () => {
  const base = makeInput({ months: withMonths(6, 100_000, 40_000) })

  test('monthly-equivalent conversions are exact', () => {
    // weekly × 52/12 (the engine's 7-day cadence — 52 weeks per 12 months)
    expect(monthlyEquivalentMinor(30_000, 'weekly')).toBe(130_000)
    expect(monthlyEquivalentMinor(10_000, 'weekly')).toBe(43_333) // rounds down
    expect(monthlyEquivalentMinor(100_000, 'monthly')).toBe(100_000)
    expect(monthlyEquivalentMinor(300_000, 'quarterly')).toBe(100_000)
    expect(monthlyEquivalentMinor(1_200_000, 'yearly')).toBe(100_000)
    // halves round up (Math.round on the exact rational)
    expect(monthlyEquivalentMinor(6, 'yearly')).toBe(1)
  })

  test('sums mixed frequencies into one monthly-equivalent cost', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          months: withMonths(6, 10_000_000, 4_000_000), // ₹1,00,000/month
          rules: [
            {
              id: 'w',
              title: 'Weekly',
              amountMinor: 30_000,
              frequency: 'weekly',
            },
            {
              id: 'm',
              title: 'Monthly',
              amountMinor: 100_000,
              frequency: 'monthly',
            },
            {
              id: 'q',
              title: 'Quarterly',
              amountMinor: 300_000,
              frequency: 'quarterly',
            },
            {
              id: 'y',
              title: 'Yearly',
              amountMinor: 1_200_000,
              frequency: 'yearly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    // ₹1,300 + ₹1,000 + ₹1,000 + ₹1,000 = ₹4,300 / month
    const cost = component.inputs.find((input) =>
      input.label.startsWith('Monthly-equivalent'),
    )
    expect(cost?.value).toBe('₹4,300.00')
    expect(component.points).toBe(10) // 4300/100000 = 4.3% ≤ 10%
  })

  test('exactly 10% of average income earns the full 10', () => {
    // average = 100000; 10% = 10000
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          rules: [
            {
              id: 'm',
              title: 'Sub',
              amountMinor: 10_000,
              frequency: 'monthly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.points).toBe(10)
    expect(component.status).toBe('ok')
  })

  test('just below 10% keeps the full 10', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          rules: [
            { id: 'm', title: 'Sub', amountMinor: 9_999, frequency: 'monthly' },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.points).toBe(10)
  })

  test('just above 10% drops below full', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          rules: [
            {
              id: 'm',
              title: 'Sub',
              amountMinor: 10_001,
              frequency: 'monthly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.points).toBeLessThan(10)
    expect(component.points).toBeCloseTo(9.9993, 4)
  })

  test('17.5% is linearly halfway (5 points)', () => {
    expect(
      componentById(
        computeHealthScore(
          withInput(base, {
            rules: [
              {
                id: 'm',
                title: 'Sub',
                amountMinor: 17_500,
                frequency: 'monthly',
              },
            ],
          }),
        ),
        'subscription-load',
      ).points,
    ).toBe(5)
  })

  test('exactly 25% earns zero', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          rules: [
            {
              id: 'm',
              title: 'Sub',
              amountMinor: 25_000,
              frequency: 'monthly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.points).toBe(0)
    expect(component.status).toBe('low')
  })

  test('just below 25% stays above zero', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          rules: [
            {
              id: 'm',
              title: 'Sub',
              amountMinor: 24_999,
              frequency: 'monthly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.points).toBeGreaterThan(0)
  })

  test('no rules at all earns the full 10 (nothing recurring is good)', () => {
    const component = componentById(
      computeHealthScore(base),
      'subscription-load',
    )
    expect(component.points).toBe(10)
    expect(component.neutral).toBe(false)
  })

  test('a YEARLY rule whose conversion rounds UP onto the 10 % leg earns the full 10', () => {
    // Window income ₹60,000 → average ₹10,000 → the boundary monthly cost
    // is ₹1,000 (100,000 paise). A yearly ₹11,999.99 (1,199,999 paise)
    // converts to round(1199999 ÷ 12) = 100,000 paise — exactly ON the leg
    // (C × 60 == window income) — so the full 10 stands even though the raw
    // yearly amount is a paisa below 12 × the boundary.
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          months: withMonths(6, 1_000_000, 40_000),
          rules: [
            {
              id: 'y',
              title: 'Yearly',
              amountMinor: 1_199_999,
              frequency: 'yearly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.points).toBe(10)
    const cost = component.inputs.find((input) =>
      input.label.startsWith('Monthly-equivalent'),
    )
    expect(cost?.value).toBe('₹1,000.00')
  })

  test('a WEEKLY rule whose conversion rounds UP past the 10 % leg drops below full', () => {
    // The same boundary, weekly: ₹230.78 × 52/12 = round(100004.67) =
    // 100,005 paise — one rounding step PAST the 100,000-paise leg, so the
    // band interpolates instead: 50 × (6,00,000 − 24 × 100,005) ÷ 18,00,000
    // ≈ 9.99967 of 10.
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          months: withMonths(6, 1_000_000, 40_000),
          rules: [
            {
              id: 'w',
              title: 'Weekly',
              amountMinor: 23_078,
              frequency: 'weekly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.points).toBeLessThan(10)
    expect(component.points).toBeCloseTo(9.99967, 4)
  })

  test('missing income data is neutral', () => {
    const component = componentById(
      computeHealthScore(
        makeInput({
          rules: [
            {
              id: 'm',
              title: 'Sub',
              amountMinor: 10_000,
              frequency: 'monthly',
            },
          ],
        }),
      ),
      'subscription-load',
    )
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(5)
    expect(component.reason).toContain('income')
  })
})

/* --------------------------------------------------------------------- *
 * Net-worth momentum (15) — latest vs six months back, ±5% legs
 * --------------------------------------------------------------------- */
describe('net-worth momentum', () => {
  const base = makeInput({ months: withMonths(6, 100_000, 40_000) })

  /** Two series points exactly six months apart: baseline, latest. */
  function series(values: [number, number]): HealthScoreInput['netWorth'] {
    return [
      { month: '2026-01', netMinor: values[0] },
      { month: '2026-07', netMinor: values[1] },
    ]
  }

  test('exactly +5% earns the full 15', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, { netWorth: series([100_000, 105_000]) }),
      ),
      'net-worth-momentum',
    )
    expect(component.points).toBe(15)
    expect(component.status).toBe('ok')
  })

  test('just above +5% keeps the full 15', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, { netWorth: series([100_000, 105_001]) }),
      ),
      'net-worth-momentum',
    )
    expect(component.points).toBe(15)
  })

  test('just below +5% stays below full (exact rational)', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, { netWorth: series([100_000, 104_999]) }),
      ),
      'net-worth-momentum',
    )
    expect(component.points).toBeLessThan(15)
    expect(component.points).toBeCloseTo(14.9985, 4)
    expect(component.status).toBe('ok')
  })

  test('+2% is linear between (10.5 of 15)', () => {
    expect(
      componentById(
        computeHealthScore(
          withInput(base, { netWorth: series([100_000, 102_000]) }),
        ),
        'net-worth-momentum',
      ).points,
    ).toBe(10.5)
  })

  test('flat net worth scores the linear midpoint (7.5)', () => {
    expect(
      componentById(
        computeHealthScore(
          withInput(base, { netWorth: series([100_000, 100_000]) }),
        ),
        'net-worth-momentum',
      ).points,
    ).toBe(7.5)
  })

  test('exactly −5% earns zero', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, { netWorth: series([100_000, 95_000]) }),
      ),
      'net-worth-momentum',
    )
    expect(component.points).toBe(0)
    expect(component.status).toBe('low')
  })

  test('just below −5% earns zero, just above stays above zero', () => {
    const below = componentById(
      computeHealthScore(
        withInput(base, { netWorth: series([100_000, 94_999]) }),
      ),
      'net-worth-momentum',
    )
    expect(below.points).toBe(0)
    const above = componentById(
      computeHealthScore(
        withInput(base, { netWorth: series([100_000, 95_001]) }),
      ),
      'net-worth-momentum',
    )
    expect(above.points).toBeGreaterThan(0)
    // change −4,999 of |1,00,000| → 7.5 − 150 × 4999 ÷ 100000 = 0.0015
    expect(above.points).toBeCloseTo(0.0015, 6)
  })

  test('a negative baseline is measured against its absolute value', () => {
    // −₹1,000 → −₹950 is a +5% improvement (of |baseline|) → full 15
    const component = componentById(
      computeHealthScore(
        withInput(base, { netWorth: series([-100_000, -95_000]) }),
      ),
      'net-worth-momentum',
    )
    expect(component.points).toBe(15)
  })

  test('the baseline is the latest point at least six months back', () => {
    // points: 2025-12 (₹1,000), 2026-01 (₹2,000), 2026-07 (₹2,200).
    // baseline = 2026-01 (last month ≤ 2026-01), +10% → full 15.
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          netWorth: [
            { month: '2025-12', netMinor: 100_000 },
            { month: '2026-01', netMinor: 200_000 },
            { month: '2026-07', netMinor: 220_000 },
          ],
        }),
      ),
      'net-worth-momentum',
    )
    expect(component.points).toBe(15)
    const then = component.inputs.find((input) =>
      input.label.startsWith('Net worth 6 months ago'),
    )
    expect(then?.value).toBe('₹2,000.00')
  })

  test('fewer than two history points is neutral', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          netWorth: [{ month: '2026-07', netMinor: 100_000 }],
        }),
      ),
      'net-worth-momentum',
    )
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(7.5)
    expect(component.status).toBe('neutral')
    expect(component.reason).toContain('two months')
  })

  test('a shorter span is neutral with the missing count', () => {
    const component = componentById(
      computeHealthScore(
        withInput(base, {
          netWorth: [
            { month: '2026-04', netMinor: 100_000 },
            { month: '2026-05', netMinor: 105_000 },
            { month: '2026-06', netMinor: 110_000 },
            { month: '2026-07', netMinor: 115_000 },
          ],
        }),
      ),
      'net-worth-momentum',
    )
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(7.5)
    expect(component.reason).toContain('Needs 3 more months')
  })

  test('a zero baseline is neutral', () => {
    const component = componentById(
      computeHealthScore(withInput(base, { netWorth: series([0, 50_000]) })),
      'net-worth-momentum',
    )
    expect(component.neutral).toBe(true)
    expect(component.points).toBe(7.5)
  })
})

/* --------------------------------------------------------------------- *
 * Whole DTO: order, total, neutrality, determinism (AC16.1/AC16.2)
 * --------------------------------------------------------------------- */
describe('the score', () => {
  test('components come in the published order with their weights', () => {
    const result = computeHealthScore(makeInput())
    expect(result.components.map((component) => component.id)).toEqual([
      'savings-rate',
      'budget-discipline',
      'fixed-cost-burden',
      'subscription-load',
      'net-worth-momentum',
    ])
    expect(result.components.map((component) => component.maxPoints)).toEqual([
      40, 20, 15, 10, 15,
    ])
  })

  test('a fresh user scores exactly 50, everything neutral', () => {
    const result = computeHealthScore(makeInput())
    expect(result.total).toBe(50)
    for (const component of result.components) {
      expect(component.neutral).toBe(true)
      expect(component.status).toBe('neutral')
      expect(component.points).toBe(component.maxPoints / 2)
      expect(component.reason.length).toBeGreaterThan(0)
    }
  })

  test('total is the sum of the components', () => {
    const result = computeHealthScore(
      makeInput({
        months: withMonths(6, 100_000, 80_000), // 40
        budgets: [{ categoryId: 'c', categoryName: 'C', status: 'ok' }], // 20
        fixedCostMinor: 50_000, // 15
        rules: [
          { id: 'm', title: 'Sub', amountMinor: 10_000, frequency: 'monthly' },
        ], // 10
        netWorth: [
          { month: '2026-01', netMinor: 100_000 },
          { month: '2026-07', netMinor: 105_000 },
        ], // 15
      }),
    )
    expect(result.total).toBe(100)
    const sum = result.components.reduce(
      (total, component) => total + component.points,
      0,
    )
    expect(result.total).toBe(sum)
  })

  test('the same input produces a deep-equal DTO twice (determinism)', () => {
    const input = makeInput({
      months: withMonths(6, 100_000, 85_000),
      budgets: [{ categoryId: 'c', categoryName: 'C', status: 'warning' }],
      fixedCostMinor: 65_000,
      rules: [
        { id: 'w', title: 'Weekly', amountMinor: 30_000, frequency: 'weekly' },
      ],
      netWorth: [
        { month: '2026-01', netMinor: 100_000 },
        { month: '2026-07', netMinor: 102_000 },
      ],
    })
    expect(computeHealthScore(input)).toEqual(computeHealthScore(input))
  })

  test('the output validates against the published DTO schema', () => {
    const result = computeHealthScore(
      makeInput({
        months: withMonths(3, 100_000, 85_000),
        netWorth: [
          { month: '2026-01', netMinor: 100_000 },
          { month: '2026-07', netMinor: 102_000 },
        ],
      }),
    )
    expect(healthScoreDto.safeParse(result).success).toBe(true)
  })
})
