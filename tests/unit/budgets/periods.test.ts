/**
 * The pure period fold (BUD-01, task 4.3, plan §The pure fold) — the
 * roadmap's seven fixtures in paise plus the boundary cases: caps, opening
 * carry, refunds, interrupted runs, mid-run amount changes, archived and
 * restored rows, month/year transitions, leap-year February, currency
 * separation and integer overflow. Also pins the period-kind contract
 * tuple (task 4.2) and `buildBudgetMonth` with and without the fold.
 */
import { describe, expect, test } from 'vitest'
import type { z } from 'zod'

import {
  buildBudgetMonth,
  type BudgetRowLike,
  type SpentRowLike,
} from '../../../src/features/budgets/assemble'
import {
  budgetPeriodKindEnum,
  type budgets,
} from '../../../src/db/schema/budgets'
import {
  BUDGET_PERIOD_KINDS,
  budgetPeriodKindSchema,
  type BudgetPeriodKind,
} from '../../../src/features/budgets/contracts'
import {
  foldBudgetPeriod,
  type BudgetPeriodMonth,
  type BudgetPeriodRow,
} from '../../../src/features/budgets/periods'

/** TypeScript's strictest equality (the vitest idiom): compile-time only. */
type Equal<TLeft, TRight> =
  (<T>() => T extends TLeft ? 1 : 2) extends <T>() => T extends TRight ? 1 : 2
    ? true
    : false
type Expect<T extends true> = T

const BASE = 5_000

/** A rollover row governing January 2026 unless overridden. */
function row(overrides: Partial<BudgetPeriodRow> = {}): BudgetPeriodRow {
  return {
    effectiveFrom: '2026-01-01',
    currency: 'INR',
    amountMinor: BASE,
    periodKind: 'rollover',
    openingCarryMinor: 0,
    carryCapMinor: null,
    archived: false,
    ...overrides,
  }
}

/** `fold()` for INR: rows plus (month, spend) pairs in one currency. */
function fold(
  viewedMonth: string,
  rows: BudgetPeriodRow[],
  spend: Array<[string, number]> = [],
): ReturnType<typeof foldBudgetPeriod> {
  return foldBudgetPeriod({
    viewedMonth,
    currency: 'INR',
    rows,
    spend: spend.map(([month, spentMinor]) => ({ month, spentMinor })),
  })
}

/* --------------------------------------------------------------------- *
 * The roadmap's seven fixtures (plan §Model, in paise)
 * --------------------------------------------------------------------- */
describe('the roadmap fixtures', () => {
  test('travel starts January, base 5,000, opening 0: March carries 10,000 in', () => {
    const rows = [row()]
    const march = fold('2026-03-01', rows, [
      ['2026-01', 0],
      ['2026-02', 0],
      ['2026-03', 12_000],
    ])
    expect(march).toEqual({
      periodKind: 'rollover',
      baseMinor: 5_000,
      budgetMinor: 15_000,
      carryInMinor: 10_000,
      spentMinor: 12_000,
      carriesOutMinor: 3_000,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
    })
    const april = fold('2026-04-01', rows, [
      ['2026-01', 0],
      ['2026-02', 0],
      ['2026-03', 12_000],
    ])
    expect(april).toMatchObject({
      carryInMinor: 3_000,
      budgetMinor: 8_000,
      carriesOutMinor: 8_000,
    })
  })

  test('first month over: no carry-in, January starts at 5,000 again', () => {
    const rows = [row({ effectiveFrom: '2025-12-01' })]
    const december = fold('2025-12-01', rows, [['2025-12', 599_182]])
    expect(december).toMatchObject({
      carryInMinor: 0,
      budgetMinor: 5_000,
      spentMinor: 599_182,
      carriesOutMinor: 0,
    })
    const january = fold('2026-01-01', rows, [['2025-12', 599_182]])
    expect(january).toMatchObject({
      periodKind: 'rollover',
      carryInMinor: 0,
      budgetMinor: 5_000,
      carriesOutMinor: 5_000,
    })
  })

  test('annual travel 60,000 with March spend 12,000: 48,000 left, 5,000 a month', () => {
    const rows = [
      row({
        effectiveFrom: '2026-01-01',
        periodKind: 'annual',
        amountMinor: 60_000,
      }),
    ]
    const march = fold('2026-03-01', rows, [['2026-03', 12_000]])
    expect(march).toEqual({
      periodKind: 'annual',
      baseMinor: 60_000,
      budgetMinor: 60_000,
      carryInMinor: 0,
      spentMinor: 12_000,
      carriesOutMinor: null,
      annualMonthsElapsed: 3,
      monthlyFundingMinor: 5_000,
    })
  })

  test('health with a carry: allowance 15,000, 4,100 left', () => {
    const rows = [row()]
    const march = fold('2026-03-01', rows, [
      ['2026-01', 0],
      ['2026-02', 0],
      ['2026-03', 10_900],
    ])
    expect(march).toMatchObject({
      carryInMinor: 10_000,
      budgetMinor: 15_000,
      spentMinor: 10_900,
      carriesOutMinor: 4_100,
    })
  })

  test('backdated January purchase: every month agrees on the smaller carry', () => {
    const rows = [row()]
    expect(fold('2026-01-01', rows, [['2026-01', 2_000]])).toMatchObject({
      carryInMinor: 0,
      budgetMinor: 5_000,
      carriesOutMinor: 3_000,
    })
    expect(fold('2026-02-01', rows, [['2026-01', 2_000]])).toMatchObject({
      carryInMinor: 3_000,
      budgetMinor: 8_000,
      carriesOutMinor: 8_000,
    })
    expect(fold('2026-03-01', rows, [['2026-01', 2_000]])).toMatchObject({
      carryInMinor: 8_000,
      budgetMinor: 13_000,
    })
  })

  test('switch mid-year: monthly January–November, rollover from December', () => {
    const rows = [
      row({ periodKind: 'monthly', effectiveFrom: '2026-01-01' }),
      row({ effectiveFrom: '2026-12-01' }),
    ]
    const november = fold('2026-11-01', rows, [['2026-11', 6_000]])
    expect(november).toMatchObject({
      periodKind: 'monthly',
      carryInMinor: 0,
      budgetMinor: 5_000,
      carriesOutMinor: null,
    })
    const december = fold('2026-12-01', rows)
    expect(december).toMatchObject({
      periodKind: 'rollover',
      carryInMinor: 0,
      budgetMinor: 5_000,
    })
  })
})

/* --------------------------------------------------------------------- *
 * Rollover rules
 * --------------------------------------------------------------------- */
describe('rollover runs', () => {
  test('a cap clips what a month may carry out, even below the carry-in', () => {
    const rows = [row({ openingCarryMinor: 10_000, carryCapMinor: 2_000 })]
    expect(fold('2026-01-01', rows)).toMatchObject({
      carryInMinor: 10_000,
      budgetMinor: 15_000,
      carriesOutMinor: 2_000,
    })
    expect(fold('2026-02-01', rows)).toMatchObject({
      carryInMinor: 2_000,
      budgetMinor: 7_000,
      carriesOutMinor: 2_000,
    })
  })

  test('a cap above the remainder never bites', () => {
    const rows = [row({ carryCapMinor: 49_000 })]
    expect(
      fold('2026-01-01', rows, [['2026-01', 1_000]])?.carriesOutMinor,
    ).toBe(4_000)
  })

  test('an opening carry above zero rides on the run\u2019s first month', () => {
    const rows = [row({ openingCarryMinor: 10_000 })]
    expect(fold('2026-01-01', rows)).toMatchObject({
      carryInMinor: 10_000,
      budgetMinor: 15_000,
      carriesOutMinor: 15_000,
    })
    expect(fold('2026-02-01', rows)).toMatchObject({
      carryInMinor: 15_000,
      budgetMinor: 20_000,
    })
  })

  test('a refund-heavy month carries the refund out too, clipped by a cap', () => {
    const rows = [row()]
    expect(fold('2026-01-01', rows, [['2026-01', -20_000]])).toMatchObject({
      spentMinor: -20_000,
      budgetMinor: 5_000,
      carriesOutMinor: 25_000,
    })
    const capped = [row({ carryCapMinor: 10_000 })]
    expect(
      fold('2026-01-01', capped, [['2026-01', -20_000]])?.carriesOutMinor,
    ).toBe(10_000)
  })

  test('a run interrupted by a monthly row resets; the next run invents nothing', () => {
    const rows = [
      row({ effectiveFrom: '2026-01-01' }),
      row({
        effectiveFrom: '2026-02-01',
        periodKind: 'monthly',
        amountMinor: 7_000,
      }),
      row({ effectiveFrom: '2026-03-01' }),
    ]
    expect(fold('2026-02-01', rows, [['2026-01', 0]])).toMatchObject({
      periodKind: 'monthly',
      carryInMinor: 0,
      budgetMinor: 7_000,
      carriesOutMinor: null,
    })
    expect(fold('2026-03-01', rows, [['2026-01', 0]])).toMatchObject({
      periodKind: 'rollover',
      carryInMinor: 0,
      budgetMinor: 5_000,
    })
  })

  test('an amount change mid-run keeps the carry and switches the base', () => {
    const rows = [
      row({ effectiveFrom: '2026-01-01' }),
      row({ effectiveFrom: '2026-03-01', amountMinor: 8_000 }),
    ]
    // Zero spend throughout: January carries 5,000 out, February carries
    // 10,000 out (its allowance is carry-in + the January row's base — the
    // March row does not govern February), and the March row then raises
    // the base to 8,000 without touching the accumulated carry.
    expect(fold('2026-02-01', rows)).toMatchObject({
      carryInMinor: 5_000,
      budgetMinor: 10_000,
      carriesOutMinor: 10_000,
    })
    expect(fold('2026-03-01', rows)).toMatchObject({
      carryInMinor: 10_000,
      budgetMinor: 18_000,
      carriesOutMinor: 18_000,
    })
    expect(fold('2026-04-01', rows)).toMatchObject({
      carryInMinor: 18_000,
      budgetMinor: 26_000,
    })
  })
})

/* --------------------------------------------------------------------- *
 * Archived and restored rows (ADR-0015 interaction)
 * --------------------------------------------------------------------- */
describe('archived and restored rows', () => {
  test('an archived first row ends the run: later months start fresh', () => {
    const rows = [
      row({
        effectiveFrom: '2026-01-01',
        openingCarryMinor: 9_000,
        archived: true,
      }),
      row({ effectiveFrom: '2026-03-01' }),
    ]
    expect(fold('2026-03-01', rows)).toMatchObject({
      carryInMinor: 0,
      budgetMinor: 5_000,
    })
  })

  test('restoring the older row extends the run backwards and revives its carry', () => {
    const rows = [
      row({ effectiveFrom: '2026-01-01', openingCarryMinor: 9_000 }),
      row({ effectiveFrom: '2026-03-01' }),
    ]
    // January allows 14,000, February 19,000 — March carries 19,000 in.
    expect(fold('2026-03-01', rows)).toMatchObject({
      carryInMinor: 19_000,
      budgetMinor: 24_000,
    })
  })

  test('a mid-run archived row stops governing: the row before it rules', () => {
    const rows = [
      row({ effectiveFrom: '2026-01-01' }),
      row({ effectiveFrom: '2026-02-01', amountMinor: 9_000, archived: true }),
      row({ effectiveFrom: '2026-03-01' }),
    ]
    // February is governed by the January row (5,000), so March's carry-in
    // grows from two months of 5,000 — the archived 9,000 row never counts.
    expect(fold('2026-03-01', rows)).toMatchObject({
      carryInMinor: 10_000,
      budgetMinor: 15_000,
    })
  })

  test('no live row governing the viewed month folds to nothing', () => {
    expect(fold('2026-03-01', [row({ archived: true })])).toBeNull()
    expect(
      fold('2026-03-01', [row({ effectiveFrom: '2026-06-01' })]),
    ).toBeNull()
    expect(fold('2026-03-01', [])).toBeNull()
  })
})

/* --------------------------------------------------------------------- *
 * Annual
 * --------------------------------------------------------------------- */
describe('annual budgets', () => {
  test('year-to-date spend counts months before the row existed (D6)', () => {
    const rows = [
      row({
        effectiveFrom: '2026-03-01',
        periodKind: 'annual',
        amountMinor: 60_000,
      }),
    ]
    expect(
      fold('2026-03-01', rows, [
        ['2026-01', 5_000],
        ['2026-02', 7_000],
      ]),
    ).toMatchObject({ spentMinor: 12_000, annualMonthsElapsed: 3 })
  })

  test('monthly funding rounds to the paisa', () => {
    const rows = [row({ periodKind: 'annual', amountMinor: 60_007 })]
    expect(fold('2026-01-01', rows)?.monthlyFundingMinor).toBe(5_001)
    expect(fold('2026-01-01', rows)?.annualMonthsElapsed).toBe(1)
  })
})

/* --------------------------------------------------------------------- *
 * Calendar boundaries
 * --------------------------------------------------------------------- */
describe('month and year boundaries', () => {
  test('rollover crosses December into January', () => {
    const rows = [row({ effectiveFrom: '2025-12-01' })]
    expect(fold('2026-01-01', rows, [['2025-12', 0]])).toMatchObject({
      carryInMinor: 5_000,
      budgetMinor: 10_000,
    })
  })

  test('annual year-to-date resets on 1 January', () => {
    const rows = [
      row({
        effectiveFrom: '2025-12-01',
        periodKind: 'annual',
        amountMinor: 60_000,
      }),
    ]
    expect(fold('2025-12-01', rows, [['2025-12', 30_000]])).toMatchObject({
      spentMinor: 30_000,
      annualMonthsElapsed: 12,
    })
    expect(
      fold('2026-01-01', rows, [
        ['2025-12', 30_000],
        ['2026-01', 1_000],
      ]),
    ).toMatchObject({
      spentMinor: 1_000,
      annualMonthsElapsed: 1,
      budgetMinor: 60_000,
    })
  })

  test('leap-year February walks and carries correctly', () => {
    const rows = [row({ effectiveFrom: '2028-01-01' })]
    expect(fold('2028-02-01', rows, [['2028-02', 0]])).toMatchObject({
      carryInMinor: 5_000,
      budgetMinor: 10_000,
    })
    // January carries 5,000 in; February spends 1,000 of its 10,000
    // allowance, so March starts from a 9,000 carry.
    expect(fold('2028-03-01', rows, [['2028-02', 1_000]])).toMatchObject({
      carryInMinor: 9_000,
      budgetMinor: 14_000,
    })
  })
})

/* --------------------------------------------------------------------- *
 * Currency and arithmetic guards (ADR-0005)
 * --------------------------------------------------------------------- */
describe('currency separation and overflow', () => {
  test('two currencies of one category fold independently, never mixed', () => {
    expect(fold('2026-01-01', [row()], [['2026-01', 3_000]])).toMatchObject({
      spentMinor: 3_000,
      budgetMinor: 5_000,
    })
    const usd = foldBudgetPeriod({
      viewedMonth: '2026-01-01',
      currency: 'USD',
      rows: [row({ currency: 'USD', amountMinor: 8_000 })],
      spend: [{ month: '2026-01', spentMinor: 7_000 }],
    })
    expect(usd).toMatchObject({ spentMinor: 7_000, budgetMinor: 8_000 })
    // Rows of another currency are refused rather than mixed in.
    expect(() => fold('2026-01-01', [row({ currency: 'USD' })])).toThrow(
      RangeError,
    )
  })

  test('an allowance past the safe integer range throws instead of rounding', () => {
    const rows = [
      row({
        openingCarryMinor: 9_000_000_000_000_000,
        amountMinor: 9_000_000_000_000_000,
      }),
    ]
    expect(() => fold('2026-01-01', rows)).toThrow(RangeError)
  })

  test('an annual year-to-date past the safe integer range throws', () => {
    const rows = [row({ periodKind: 'annual', amountMinor: 60_000 })]
    expect(() =>
      fold('2026-03-01', rows, [
        ['2026-01', 9_000_000_000_000_000],
        ['2026-02', 9_000_000_000_000_000],
      ]),
    ).toThrow(RangeError)
  })

  test('malformed or duplicate spend inputs fail loudly', () => {
    expect(() =>
      fold(
        '2026-01-01',
        [row()],
        [
          ['2026-01', 1],
          ['2026-01', 2],
        ],
      ),
    ).toThrow(/duplicate/)
    expect(() => fold('2026-01-01', [row()], [['202601', 1]])).toThrow(
      RangeError,
    )
    expect(() => fold('2026-01-01', [row()], [['2026-01', 1.5]])).toThrow(
      RangeError,
    )
    expect(() =>
      fold('2026-01-01', [row({ effectiveFrom: '2026-01-15' })]),
    ).toThrow(RangeError)
  })

  test('a monthly row folded explicitly reads exactly like today\u2019s numbers', () => {
    const rows = [row({ periodKind: 'monthly' })]
    expect(fold('2026-01-01', rows, [['2026-01', 1_000]])).toEqual({
      periodKind: 'monthly',
      baseMinor: 5_000,
      budgetMinor: 5_000,
      carryInMinor: 0,
      spentMinor: 1_000,
      carriesOutMinor: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
    })
  })
})

/* --------------------------------------------------------------------- *
 * Contract pins (task 4.2)
 * --------------------------------------------------------------------- */
describe('budget period contracts (task 4.2)', () => {
  test('the pgEnum, the Zod schema and the tuple are one union', () => {
    type BudgetRow = typeof budgets.$inferSelect
    const rowKind: Expect<Equal<BudgetRow['periodKind'], BudgetPeriodKind>> =
      true
    const enumKind: Expect<
      Equal<(typeof budgetPeriodKindEnum.enumValues)[number], BudgetPeriodKind>
    > = true
    const zodKind: Expect<
      Equal<z.infer<typeof budgetPeriodKindSchema>, BudgetPeriodKind>
    > = true
    expect([rowKind, enumKind, zodKind]).toEqual([true, true, true])

    expect([...budgetPeriodKindEnum.enumValues]).toEqual(BUDGET_PERIOD_KINDS)
    for (const kind of BUDGET_PERIOD_KINDS) {
      expect(budgetPeriodKindSchema.safeParse(kind).success).toBe(true)
    }
    expect(budgetPeriodKindSchema.safeParse('weekly').success).toBe(false)
  })
})

/* --------------------------------------------------------------------- *
 * buildBudgetMonth with and without the fold
 * --------------------------------------------------------------------- */
function budget(overrides: Partial<BudgetRowLike> = {}): BudgetRowLike {
  return {
    id: 'budget-1',
    categoryId: 'travel',
    currency: 'INR',
    amountMinor: BASE,
    effectiveFrom: '2026-03-01',
    categoryName: 'Travel',
    categoryColor: '#123456',
    categoryIcon: 'plane',
    categoryIsFixed: false,
    periodKind: 'monthly',
    openingCarryMinor: 0,
    carryCapMinor: null,
    ...overrides,
  }
}

function spent(overrides: Partial<SpentRowLike> = {}): SpentRowLike {
  return {
    categoryId: 'travel',
    categoryName: 'Travel',
    categoryColor: '#123456',
    categoryIcon: 'plane',
    currency: 'INR',
    total: 0,
    ...overrides,
  }
}

const ROLLOVER_MARCH: BudgetPeriodMonth = {
  periodKind: 'rollover',
  baseMinor: 5_000,
  budgetMinor: 15_000,
  carryInMinor: 10_000,
  spentMinor: 12_000,
  carriesOutMinor: 3_000,
  annualMonthsElapsed: null,
  monthlyFundingMinor: null,
}

describe('buildBudgetMonth with the fold (BUD-01)', () => {
  test('without the fold everything is monthly, exactly as before', () => {
    const view = buildBudgetMonth(
      '2026-03',
      [budget()],
      [spent({ total: 12_000 })],
    )
    expect(view.budgets[0]).toMatchObject({
      budgetMinor: 5_000,
      spentMinor: 12_000,
      remainingMinor: -7_000,
      status: 'over',
    })
  })

  test('with the fold the allowance and the fold\u2019s spend drive the status', () => {
    const periods = new Map([['travel|INR', ROLLOVER_MARCH]])
    const view = buildBudgetMonth(
      '2026-03',
      [budget()],
      [spent({ total: 12_000 })],
      periods,
    )
    expect(view.budgets[0]).toMatchObject({
      budgetMinor: 15_000,
      spentMinor: 12_000,
      remainingMinor: 3_000,
      status: 'warning',
    })
  })

  test('a row without a fold entry stays monthly even when a sibling folds', () => {
    const periods = new Map([['travel|INR', ROLLOVER_MARCH]])
    const view = buildBudgetMonth(
      '2026-03',
      [
        budget(),
        budget({ id: 'budget-2', categoryId: 'food', categoryName: 'Food' }),
      ],
      [
        spent({ total: 12_000 }),
        spent({ categoryId: 'food', categoryName: 'Food', total: 1_000 }),
      ],
      periods,
    )
    expect(view.budgets.find((b) => b.categoryId === 'food')).toMatchObject({
      budgetMinor: 5_000,
      spentMinor: 1_000,
    })
  })

  test('annual year-to-date spend drives the status over the limit', () => {
    const periods = new Map([
      [
        'travel|INR',
        {
          periodKind: 'annual',
          baseMinor: 60_000,
          budgetMinor: 60_000,
          carryInMinor: 0,
          spentMinor: 70_000,
          carriesOutMinor: null,
          annualMonthsElapsed: 3,
          monthlyFundingMinor: 5_000,
        } satisfies BudgetPeriodMonth,
      ],
    ])
    const view = buildBudgetMonth(
      '2026-03',
      [budget({ amountMinor: 60_000 })],
      [spent({ total: 12_000 })],
      periods,
    )
    expect(view.budgets[0]).toMatchObject({
      budgetMinor: 60_000,
      spentMinor: 70_000,
      remainingMinor: -10_000,
      status: 'over',
    })
  })
})
