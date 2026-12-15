/**
 * What-if simulator (task 8.3, AC15.1–AC15.3) — boundary tests for the pure
 * engine and its Zod contract. The engine (`features/simulator/logic.ts`)
 * simulates month by month in integer paise:
 *
 * - the lump sum is added BEFORE month 1;
 * - each month: interest = round_half_up(balance × annualReturnBps ÷ 120000),
 *   applied BEFORE the month's contribution (end-of-month contributions — an
 *   ordinary annuity, the P × ((1+i)^n − 1) / i closed form);
 * - the annual step-up raises the contribution at each 12-month boundary
 *   (months 13, 25, …) by round_half_up(contribution × stepUpBps ÷ 10000);
 * - each year end records a row, and the real corpus deflates that year's
 *   nominal corpus to today's rupees with one rounding step:
 *   round_half_up(nominal ÷ (1 + inflationBps/10000)^year).
 *
 * The expected integers below were pinned from this documented algorithm
 * (scratch computation), not from the implementation — the annuity case sits
 * within a few paise of the closed form, the step-up case is hand-computed,
 * and the inflation case checks against the exact deflation expression.
 *
 * Pure logic: no database, no framework, no Date, no randomness — the plain
 * Vitest node project runs it (Architecture §10).
 */
import { describe, expect, test } from 'vitest'

import {
  PROJECTION_TOO_LARGE_MESSAGE,
  simulate,
} from '../../src/features/simulator/logic'
import {
  DEFAULT_SIMULATOR_INPUT,
  MAX_PERCENT_BPS,
  MAX_YEARS,
  simulatorInputSchema,
  type SimulatorInput,
} from '../../src/features/simulator/schema'

/** A parsed-shape input with sensible non-zero defaults, overridden per test. */
function input(overrides: Partial<SimulatorInput> = {}): SimulatorInput {
  return {
    monthlySaving: 1_000_000, // ₹10,000.00 in paise
    lumpSum: 0,
    years: 10,
    annualReturnBps: 1200, // 12 %
    inflationBps: 600, // 6 %
    annualStepUpBps: 0,
    ...overrides,
  }
}

describe('engine — known cases', () => {
  test('annuity: ₹10,000/mo for 10 years at 12 % lands within a few paise of the closed form', () => {
    const result = simulate(
      input({ inflationBps: 0, annualStepUpBps: 0, lumpSum: 0 }),
    )

    // Pinned from the documented month-by-month rounding (see file header).
    expect(result.corpusMinor).toBe(230_038_688) // ₹23,00,386.88
    expect(result.investedMinor).toBe(120_000_000) // ₹12,00,000.00
    expect(result.growthMinor).toBe(110_038_688) // ₹11,00,386.88

    // Closed form P × ((1+i)^n − 1) / i with i = 0.01, n = 120 → ₹23,00,386.89:
    // a paise of drift over 120 monthly roundings is the documented cost of
    // staying integer-exact; a few paise is the tolerance the task sets.
    const closedFormPaise = Math.round(
      1_000_000 * ((Math.pow(1.01, 120) - 1) / 0.01),
    )
    expect(closedFormPaise).toBe(230_038_689)
    expect(Math.abs(result.corpusMinor - closedFormPaise)).toBeLessThanOrEqual(
      200,
    )
  })

  test('zero return: the corpus is exactly the total invested (AC-required case)', () => {
    const result = simulate(
      input({
        monthlySaving: 100_000, // ₹1,000.00
        years: 5,
        annualReturnBps: 0,
        inflationBps: 0,
      }),
    )

    expect(result.corpusMinor).toBe(6_000_000) // ₹60,000.00
    expect(result.investedMinor).toBe(6_000_000)
    expect(result.growthMinor).toBe(0)
    expect(result.realCorpusMinor).toBe(6_000_000)
    for (const row of result.years) {
      expect(row.nominalMinor).toBe(row.investedMinor)
      expect(row.growthMinor).toBe(0)
    }
  })

  test('inflation only: the real corpus deflates by 1.06^10 with one rounding step', () => {
    const result = simulate(
      input({
        monthlySaving: 100_000, // ₹1,000.00
        years: 10,
        annualReturnBps: 0,
        inflationBps: 600,
      }),
    )

    // 0 % return → nominal is exactly ₹1,20,000.00 = 12,000,000 paise.
    expect(result.corpusMinor).toBe(12_000_000)
    expect(result.realCorpusMinor).toBeLessThan(result.corpusMinor)
    // The documented deflation rule, stated as the expression itself.
    expect(result.realCorpusMinor).toBe(
      Math.round(12_000_000 / Math.pow(1.06, 10)),
    )
    expect(result.realCorpusMinor).toBe(6_700_737) // ₹67,007.37
    // Every year's row deflates by the same rule.
    for (const row of result.years) {
      expect(row.realMinor).toBe(
        Math.round(row.nominalMinor / Math.pow(1.06, row.year)),
      )
    }
  })

  test('step-up: a 12 % annual raise matches the hand-computed schedule', () => {
    // Months 1–12: ₹1,000/mo. Month 13: +12 % → ₹1,120/mo.
    // Month 25: +12 % → ₹1,254.40/mo. Zero return → corpus = invested.
    const result = simulate(
      input({
        monthlySaving: 100_000,
        years: 3,
        annualReturnBps: 0,
        inflationBps: 0,
        annualStepUpBps: 1200,
      }),
    )

    expect(result.corpusMinor).toBe(4_049_280) // ₹40,492.80
    // 12 × 1,00,000 + 12 × 1,12,000 + 12 × 1,25,440, hand-computed.
    expect(result.investedMinor).toBe(1_200_000 + 1_344_000 + 1_505_280)
    expect(result.years.map((row) => row.investedMinor)).toEqual([
      1_200_000, 2_544_000, 4_049_280,
    ])
    expect(result.growthMinor).toBe(0)
  })

  test('lump sum: added before month 1 and grown by the whole horizon', () => {
    const result = simulate(
      input({
        monthlySaving: 100_000, // ₹1,000.00
        lumpSum: 1_000_000, // ₹10,000.00
        years: 1,
        annualReturnBps: 1200,
        inflationBps: 0,
      }),
    )

    expect(result.investedMinor).toBe(2_200_000) // ₹22,000.00
    expect(result.corpusMinor).toBe(2_395_074) // ₹23,950.74, pinned
    // Closed form lump×1.01^12 + 1000×((1.01^12−1)/0.01) = ₹23,950.75.
    const closedFormPaise = Math.round(
      1_000_000 * Math.pow(1.01, 12) +
        100_000 * ((Math.pow(1.01, 12) - 1) / 0.01),
    )
    expect(closedFormPaise).toBe(2_395_075)
    expect(Math.abs(result.corpusMinor - closedFormPaise)).toBeLessThanOrEqual(
      200,
    )
    expect(result.growthMinor).toBe(195_074)
  })

  test('single-year edge: exactly one row and the invariants hold', () => {
    const result = simulate(
      input({
        monthlySaving: 50_000, // ₹500.00
        years: 1,
        annualReturnBps: 1200,
        inflationBps: 600,
      }),
    )

    expect(result.years).toHaveLength(1)
    const row = result.years[0]
    expect(row?.year).toBe(1)
    expect(row?.investedMinor).toBe(600_000)
    expect(row?.nominalMinor).toBe(634_125) // ₹6,341.25, pinned
    expect(row?.realMinor).toBe(598_231)
    expect(row?.growthMinor).toBe(34_125)
    expect(result.corpusMinor).toBe(row?.nominalMinor)
  })

  test('the maximum horizon of 50 years runs and yields 50 rows', () => {
    const result = simulate(
      input({
        monthlySaving: 10_000, // ₹100.00
        years: MAX_YEARS,
        annualReturnBps: 0,
        inflationBps: 0,
      }),
    )

    expect(result.years).toHaveLength(MAX_YEARS)
    expect(result.corpusMinor).toBe(10_000 * 12 * MAX_YEARS)
  })

  test('a projection beyond the safe integer range throws instead of drifting', () => {
    // Schema-legal input (parseAmount's ceiling is ~₹1e13) whose corpus cannot
    // be held exactly in a float64 — the engine must refuse, not approximate.
    expect(() =>
      simulate(
        input({
          monthlySaving: 999_999_999_999_900, // ₹99,99,999,99,999.00
          years: 50,
        }),
      ),
    ).toThrow(RangeError)
  })

  test('100 % return over the full 50-year horizon overflows and throws RangeError', () => {
    // The OTHER overflow path: a MODEST principal compounding at the
    // percentage cap (10000 bps) until it leaves the safe range. The error
    // must be the documented RangeError carrying the UI's message — never
    // silently-wrapped garbage numbers.
    const overflow = input({
      monthlySaving: 1_000_000, // ₹10,000.00
      years: MAX_YEARS,
      annualReturnBps: MAX_PERCENT_BPS, // 100 %
    })
    expect(() => simulate(overflow)).toThrow(RangeError)
    expect(() => simulate(overflow)).toThrow(PROJECTION_TOO_LARGE_MESSAGE)
  })

  test('lump sum with NO monthly contribution: the engine totals a zero annuity', () => {
    // The CONTRACT forbids a zero monthly saving (requiredAmount rejects
    // '0'), but the pure engine must still be total: every month adds zero,
    // so the corpus is exactly the grown lump sum and invested is the lump
    // sum alone. Zero return keeps every integer exact.
    const result = simulate(
      input({
        monthlySaving: 0,
        lumpSum: 5_000_000, // ₹50,000.00
        years: 3,
        annualReturnBps: 0,
        inflationBps: 0,
      }),
    )
    expect(result.investedMinor).toBe(5_000_000)
    expect(result.corpusMinor).toBe(5_000_000)
    expect(result.growthMinor).toBe(0)
    expect(result.years).toHaveLength(3)
    expect(result.years.every((row) => row.investedMinor === 5_000_000)).toBe(
      true,
    )
    expect(result.years.every((row) => row.growthMinor === 0)).toBe(true)
  })

  test('step-up 100 %: the contribution doubles at months 13 and 25 only', () => {
    // Hand-computed schedule at 0 % return: contributions ₹1,00,000 (m1-12),
    // ₹2,00,000 (m13-24), ₹4,00,000 (m25-36) → invested 12/36/84 lakh paise
    // and zero growth anywhere. The step-up must never touch month 1.
    const result = simulate(
      input({
        monthlySaving: 10_000_000, // ₹1,00,000.00
        years: 3,
        annualReturnBps: 0,
        inflationBps: 0,
        annualStepUpBps: MAX_PERCENT_BPS, // 100 %
      }),
    )
    expect(result.years.map((row) => row.investedMinor)).toEqual([
      120_000_000, 360_000_000, 840_000_000,
    ])
    expect(result.investedMinor).toBe(840_000_000)
    expect(result.corpusMinor).toBe(840_000_000)
    expect(result.growthMinor).toBe(0)
    expect(result.realCorpusMinor).toBe(840_000_000)
  })
})

describe('engine — invariants (AC15.2, phase acceptance)', () => {
  // The raw defaults through the contract — the same path the page takes.
  const DEFAULTS: SimulatorInput = simulatorInputSchema.parse(
    DEFAULT_SIMULATOR_INPUT,
  )
  const result = simulate(DEFAULTS)

  test('identical input gives the identical output (pure: no Date, no randomness)', () => {
    const again = simulate(DEFAULTS)
    expect(again).toEqual(result)
    expect(JSON.stringify(again)).toBe(JSON.stringify(result))
  })

  test('the yearly table is consistent with the headline outputs', () => {
    const last = result.years[result.years.length - 1]
    expect(last).toBeDefined()

    // corpus = last row; invested + growth = corpus; real = last row's real.
    expect(result.corpusMinor).toBe(last?.nominalMinor)
    expect(result.investedMinor + result.growthMinor).toBe(result.corpusMinor)
    expect(result.realCorpusMinor).toBe(last?.realMinor)
    expect(result.corpusMinor).toBe(230_038_688)
    expect(result.realCorpusMinor).toBe(128_452_402)

    for (const [index, row] of result.years.entries()) {
      expect(row.year).toBe(index + 1)
      expect(row.growthMinor).toBe(row.nominalMinor - row.investedMinor)
      expect(row.realMinor).toBeLessThanOrEqual(row.nominalMinor)
      // With a positive return the corpus never falls below what went in.
      expect(row.nominalMinor).toBeGreaterThanOrEqual(row.investedMinor)
    }
  })
})

describe('contract — simulatorInputSchema (AC15.1)', () => {
  test('a raw draft parses to paise and basis points', () => {
    const parsed = simulatorInputSchema.safeParse({
      monthlySaving: '10,000',
      lumpSum: '₹5,50,000.50',
      years: '10',
      annualReturnBps: '12.5',
      inflationBps: '6',
      annualStepUpBps: '0',
    })

    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.data.monthlySaving).toBe(1_000_000)
    expect(parsed.data.lumpSum).toBe(55_000_050)
    expect(parsed.data.years).toBe(10)
    expect(parsed.data.annualReturnBps).toBe(1250)
    expect(parsed.data.inflationBps).toBe(600)
    expect(parsed.data.annualStepUpBps).toBe(0)
  })

  test('an absent or empty lump sum defaults to 0', () => {
    const omitted = simulatorInputSchema.safeParse({
      monthlySaving: '1000',
      years: '5',
      annualReturnBps: '0',
      inflationBps: '0',
      annualStepUpBps: '0',
    })
    expect(omitted.success).toBe(true)
    if (omitted.success) expect(omitted.data.lumpSum).toBe(0)

    const empty = simulatorInputSchema.safeParse({
      monthlySaving: '1000',
      lumpSum: '',
      years: '5',
      annualReturnBps: '0',
      inflationBps: '0',
      annualStepUpBps: '0',
    })
    expect(empty.success).toBe(true)
    if (empty.success) expect(empty.data.lumpSum).toBe(0)
  })

  test('zero return and zero inflation are legal; 2-decimal percentages parse to exact bps', () => {
    const parsed = simulatorInputSchema.safeParse({
      monthlySaving: '500',
      years: '1',
      annualReturnBps: '0',
      inflationBps: '0.01',
      annualStepUpBps: '100',
    })
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.data.annualReturnBps).toBe(0)
    expect(parsed.data.inflationBps).toBe(1)
    expect(parsed.data.annualStepUpBps).toBe(10000)
  })

  test('money validation matrix', () => {
    const attempt = (field: 'monthlySaving' | 'lumpSum', value: string) =>
      simulatorInputSchema.safeParse({
        monthlySaving: field === 'monthlySaving' ? value : '1000',
        lumpSum: field === 'lumpSum' ? value : '',
        years: '5',
        annualReturnBps: '0',
        inflationBps: '0',
        annualStepUpBps: '0',
      })

    expect(attempt('monthlySaving', '').success).toBe(false)
    expect(attempt('monthlySaving', 'abc').success).toBe(false)
    expect(attempt('monthlySaving', '-5').success).toBe(false)
    expect(attempt('monthlySaving', '10.005').success).toBe(false)
    expect(attempt('monthlySaving', '0').success).toBe(false)
    // The lump sum may be empty (→ 0) but a provided value follows the same rules.
    expect(attempt('lumpSum', '').success).toBe(true)
    expect(attempt('lumpSum', '-1').success).toBe(false)
    expect(attempt('lumpSum', '1,00,000.999').success).toBe(false)

    const message = attempt('monthlySaving', 'abc')
    expect(message.success).toBe(false)
    if (!message.success) {
      expect(message.error.issues[0]?.message).toBe(
        'Enter a number, like 1,250.50.',
      )
    }
  })

  test('years validation matrix', () => {
    const attempt = (value: string) =>
      simulatorInputSchema.safeParse({
        monthlySaving: '1000',
        years: value,
        annualReturnBps: '0',
        inflationBps: '0',
        annualStepUpBps: '0',
      })

    expect(attempt('0').success).toBe(false)
    expect(attempt('51').success).toBe(false)
    expect(attempt('2.5').success).toBe(false)
    expect(attempt('').success).toBe(false)
    expect(attempt('abc').success).toBe(false)
    expect(attempt('1').success).toBe(true)
    expect(attempt('50').success).toBe(true)
  })

  test('percentage validation matrix', () => {
    const attempt = (
      field: 'annualReturnBps' | 'inflationBps' | 'annualStepUpBps',
      value: string,
    ) =>
      simulatorInputSchema.safeParse({
        monthlySaving: '1000',
        years: '5',
        annualReturnBps: field === 'annualReturnBps' ? value : '0',
        inflationBps: field === 'inflationBps' ? value : '0',
        annualStepUpBps: field === 'annualStepUpBps' ? value : '0',
      })

    for (const field of [
      'annualReturnBps',
      'inflationBps',
      'annualStepUpBps',
    ] as const) {
      expect(attempt(field, '').success).toBe(false)
      expect(attempt(field, '-1').success).toBe(false)
      expect(attempt(field, 'abc').success).toBe(false)
      expect(attempt(field, '12.505').success).toBe(false) // 3 decimals
      expect(attempt(field, '101').success).toBe(false) // above the 0–100 cap
      expect(attempt(field, '0').success).toBe(true)
      expect(attempt(field, '12.5').success).toBe(true)
    }

    const range = attempt('annualReturnBps', '101')
    expect(range.success).toBe(false)
    if (!range.success) {
      expect(range.error.issues[0]?.message).toBe(
        'Use a percentage between 0 and 100.',
      )
    }
  })
})
