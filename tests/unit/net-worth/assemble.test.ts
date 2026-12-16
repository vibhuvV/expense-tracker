/**
 * The pure half of the net-worth read models (task 7.1, AC10.3/AC10.5):
 * the SQL rows are per-(currency, type) signed sums; assembly only pivots.
 * Signed contributions, per-currency separation, crore-scale
 * exactness and the safe-integer guards.
 */
import { describe, expect, test } from 'vitest'

import {
  assembleCurrencyTotals,
  assembleSeriesPoints,
} from '../../../src/features/net-worth/assemble'
import { MAX_AMOUNT_MINOR } from '../../../src/lib/money'

describe('assembleCurrencyTotals (AC10.3)', () => {
  test('a positive liability balance adds to net worth', () => {
    const totals = assembleCurrencyTotals([
      { currency: 'INR', type: 'asset', total: 300_000_000 }, // ₹30,00,000
      { currency: 'INR', type: 'liability', total: 50_000_000 }, // ₹5,00,000 credit
    ])
    expect(totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 300_000_000,
        liabilitiesMinor: 50_000_000,
        netMinor: 350_000_000,
      },
    ])
  })

  test('a negative liability balance reduces net worth', () => {
    const totals = assembleCurrencyTotals([
      { currency: 'INR', type: 'asset', total: 100_000 }, // ₹1,000.00
      { currency: 'INR', type: 'liability', total: -10_000 }, // ₹100.00 owed
    ])
    expect(totals[0]).toMatchObject({
      assetsMinor: 100_000,
      liabilitiesMinor: -10_000,
      netMinor: 90_000,
    })
  })

  test('₹1,000 asset and −₹400 debt give ₹600 net worth', () => {
    const totals = assembleCurrencyTotals([
      { currency: 'INR', type: 'asset', total: 100_000 },
      { currency: 'INR', type: 'liability', total: -40_000 },
    ])
    expect(totals[0]?.netMinor).toBe(60_000)
  })

  test('currencies are never summed across (ADR-0005)', () => {
    const totals = assembleCurrencyTotals([
      { currency: 'INR', type: 'asset', total: 10_000 },
      { currency: 'USD', type: 'asset', total: 5_000 },
      { currency: 'INR', type: 'liability', total: 1_000 },
    ])
    expect(totals).toHaveLength(2)
    expect(totals.find((t) => t.currency === 'INR')).toEqual({
      currency: 'INR',
      assetsMinor: 10_000,
      liabilitiesMinor: 1_000,
      netMinor: 11_000,
    })
    expect(totals.find((t) => t.currency === 'USD')).toEqual({
      currency: 'USD',
      assetsMinor: 5_000,
      liabilitiesMinor: 0,
      netMinor: 5_000,
    })
  })

  test('crore-scale exactness: ₹3,00,00,000.00 round-trips as 3e9 paise (AC10.5)', () => {
    const threeCrore = 3_000_000_000 // stored paise for ₹3 crore
    expect(Number.isSafeInteger(threeCrore)).toBe(true)
    const totals = assembleCurrencyTotals([
      { currency: 'INR', type: 'asset', total: threeCrore },
      { currency: 'INR', type: 'asset', total: threeCrore },
    ])
    expect(totals[0]?.assetsMinor).toBe(6_000_000_000)
    expect(totals[0]?.netMinor).toBe(6_000_000_000)
  })

  test('3,000,000,000,000 paise (₹3,000 crore) stays exact', () => {
    const giant = 3_000_000_000_000
    expect(Number.isSafeInteger(giant)).toBe(true)
    const totals = assembleCurrencyTotals([
      { currency: 'INR', type: 'asset', total: giant },
    ])
    expect(totals[0]?.assetsMinor).toBe(3_000_000_000_000)
    expect(totals[0]?.netMinor).toBe(3_000_000_000_000)
  })

  test('an all-liability currency nets negative when the debt is owed', () => {
    const totals = assembleCurrencyTotals([
      { currency: 'USD', type: 'liability', total: -75_00 },
    ])
    expect(totals[0]).toMatchObject({
      liabilitiesMinor: -75_00,
      netMinor: -75_00,
    })
  })

  test('output is sorted by currency code, deterministic', () => {
    const totals = assembleCurrencyTotals([
      { currency: 'USD', type: 'asset', total: 1 },
      { currency: 'EUR', type: 'asset', total: 2 },
      { currency: 'INR', type: 'asset', total: 3 },
    ])
    expect(totals.map((t) => t.currency)).toEqual(['EUR', 'INR', 'USD'])
  })

  test('empty rows → empty totals', () => {
    expect(assembleCurrencyTotals([])).toEqual([])
  })

  test('an unsafe total is refused, never rounded (ADR-0005)', () => {
    const overflow = MAX_AMOUNT_MINOR // two maxima together leave 2^53
    expect(() =>
      assembleCurrencyTotals([
        { currency: 'INR', type: 'asset', total: overflow },
        { currency: 'INR', type: 'asset', total: overflow },
      ]),
    ).toThrow(RangeError)
  })
})

describe('assembleSeriesPoints (AC10.4)', () => {
  test('pivots months ascending with per-currency totals', () => {
    const points = assembleSeriesPoints([
      { month: '2026-03', currency: 'INR', type: 'asset', total: 30_000 },
      { month: '2026-02', currency: 'INR', type: 'asset', total: 20_000 },
      { month: '2026-02', currency: 'INR', type: 'liability', total: 5_000 },
    ])
    expect(points.map((p) => p.month)).toEqual(['2026-02', '2026-03'])
    expect(points[0]?.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 20_000,
        liabilitiesMinor: 5_000,
        netMinor: 25_000,
      },
    ])
    expect(points[1]?.totals[0]?.netMinor).toBe(30_000)
  })

  test('series combines positive and negative liability balances', () => {
    const points = assembleSeriesPoints([
      { month: '2026-06', currency: 'INR', type: 'asset', total: 100_000 },
      // ₹400 debt and ₹100 credit.
      { month: '2026-06', currency: 'INR', type: 'liability', total: -40_000 },
      { month: '2026-06', currency: 'INR', type: 'liability', total: 10_000 },
    ])
    expect(points[0]?.totals[0]).toMatchObject({
      assetsMinor: 100_000,
      liabilitiesMinor: -30_000,
      netMinor: 70_000,
    })
  })

  test('months the SQL did not return simply do not exist', () => {
    // The repo yields rows only for months with a snapshot as-of month end;
    // the axis holes are absent by construction (documented DTO shape).
    const points = assembleSeriesPoints([
      { month: '2026-01', currency: 'INR', type: 'asset', total: 1 },
      { month: '2026-03', currency: 'INR', type: 'asset', total: 2 },
    ])
    expect(points.map((p) => p.month)).toEqual(['2026-01', '2026-03'])
    expect(points.find((p) => p.month === '2026-02')).toBeUndefined()
  })

  test('empty rows → empty series', () => {
    expect(assembleSeriesPoints([])).toEqual([])
  })
})
