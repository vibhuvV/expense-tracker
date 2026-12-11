/**
 * Money foundations (task 3.2, ADR-0005): string-only parsing into integer
 * paise, exact Indian-grouped formatting with integer math, and safe-integer
 * sums. Pure functions — no framework imports.
 */
import { describe, expect, test } from 'vitest'

import {
  AmountParseError,
  formatMoney,
  MAX_AMOUNT_MINOR,
  parseAmount,
  sumMinor,
} from '../../src/lib/money'

/** Runs parseAmount and hands back the thrown reason (must exist). */
function failureOf(text: string) {
  try {
    parseAmount(text)
  } catch (error) {
    expect(error, `expected "${text}" to be rejected`).toBeInstanceOf(
      AmountParseError,
    )
    return (error as AmountParseError).reason
  }
  throw new Error(`expected "${text}" to be rejected`)
}

describe('parseAmount', () => {
  test('parses plain rupees and paise to integer minor units', () => {
    expect(parseAmount('1500')).toBe(1500_00)
    expect(parseAmount('1500.5')).toBe(1500_50)
    expect(parseAmount('0.05')).toBe(5)
    expect(parseAmount('12.34')).toBe(1234)
    expect(parseAmount('00,700.5')).toBe(700_50) // leading zeros are fine
  })

  test('strips the ₹ symbol and commas (Indian and plain grouping)', () => {
    expect(parseAmount('₹1,20,000')).toBe(12_000_000) // Indian grouping
    expect(parseAmount('1,200,000')).toBe(1_200_000_00) // plain grouping
    expect(parseAmount('₹ 1,20,000.75')).toBe(12_000_075)
    expect(parseAmount('1,20,000.75')).toBe(12_000_075)
    expect(parseAmount('500₹')).toBe(500_00) // trailing symbol
  })

  test('accepts leading and trailing spaces', () => {
    expect(parseAmount('  250 ')).toBe(250_00)
    expect(parseAmount('\t₹2,500.25\n')).toBe(250_025)
  })

  test('rejects the empty and whitespace-only input', () => {
    expect(failureOf('')).toBe('empty')
    expect(failureOf('   ')).toBe('empty')
  })

  test('rejects non-numeric text', () => {
    expect(failureOf('abc')).toBe('format')
    expect(failureOf('12,3')).toBe('format') // malformed grouping
    expect(failureOf('1,2000')).toBe('format')
    expect(failureOf('12.3.4')).toBe('format')
    expect(failureOf('.5')).toBe('format')
    expect(failureOf('5.')).toBe('format')
    expect(failureOf('₹₹5')).toBe('format')
    expect(failureOf('12 300')).toBe('format')
    expect(failureOf('١٢٣')).toBe('format') // non-ASCII digits
  })

  test('rejects more than two decimals', () => {
    expect(failureOf('12.345')).toBe('decimals')
    expect(failureOf('0.001')).toBe('decimals')
    expect(failureOf('₹1,200.000')).toBe('decimals')
  })

  test('rejects negative amounts', () => {
    expect(failureOf('-5')).toBe('sign')
    expect(failureOf('-0.01')).toBe('sign')
    expect(failureOf('₹-1,200')).toBe('sign')
  })

  test('rejects zero in every spelling', () => {
    expect(failureOf('0')).toBe('zero')
    expect(failureOf('0.00')).toBe('zero')
    expect(failureOf('₹0')).toBe('zero')
    expect(failureOf('0,000.00')).toBe('zero')
  })

  test('rejects amounts outside the safe integer range', () => {
    expect(failureOf('99999999999999999')).toBe('range') // 17 rupee digits
    expect(parseAmount('9999999999999.99')).toBe(999_999_999_999_999) // 13 digits is fine
  })

  test('13 rupee digits is the exact upper bound: 14 digits is a range error', () => {
    expect(failureOf('10000000000000')).toBe('range') // 14 digits, no commas
    expect(failureOf('9,999,999,999,999,999.99')).toBe('range') // 16 digits
  })

  test.each([
    { text: '0.01', minor: 1 },
    { text: '0.10', minor: 10 },
    { text: '0.99', minor: 99 },
    { text: '12.30', minor: 1230 }, // trailing paise zero stays exact
    { text: '1,00,000', minor: 10_000_000 }, // exact lakh, Indian grouping
    { text: '₹1,50,000.00', minor: 15_000_000 }, // the PRD's UX example verbatim
    { text: '9,999,999,999,999.99', minor: 999_999_999_999_999 }, // max shape
  ])('parses $text to exactly $minor paise', ({ text, minor }) => {
    expect(parseAmount(text)).toBe(minor)
  })

  test('parsing and formatting are inverse operations on the 2-decimal canon', () => {
    expect(formatMoney(parseAmount('₹1,50,000.00'), 'INR')).toBe('₹1,50,000.00')
    expect(formatMoney(parseAmount('9,999,999,999,999.99'), 'INR')).toBe(
      '₹99,99,99,99,99,999.99',
    )
  })
})

describe('formatMoney', () => {
  test('formats with exact Indian digit grouping (integer math)', () => {
    expect(formatMoney(0, 'INR')).toBe('₹0.00')
    expect(formatMoney(5, 'INR')).toBe('₹0.05')
    expect(formatMoney(50, 'INR')).toBe('₹0.50')
    expect(formatMoney(1200_00, 'INR')).toBe('₹1,200.00')
    expect(formatMoney(12_000_00, 'INR')).toBe('₹12,000.00')
    expect(formatMoney(12_000_000_00, 'INR')).toBe('₹1,20,00,000.00')
  })

  test('formats crore-scale amounts exactly', () => {
    // ₹3 crore = 3,00,00,000 rupees = 3,000,000,000 paise.
    expect(formatMoney(3_000_000_000, 'INR')).toBe('₹3,00,00,000.00')
    // Beyond 2^31 and near the safe-integer guard: ₹99,99,99,99,99,999.99.
    expect(formatMoney(999_999_999_999_999, 'INR')).toBe(
      '₹99,99,99,99,99,999.99',
    )
  })

  test('groups 2-digit and 3-digit runs the way en-IN does', () => {
    expect(formatMoney(1_00, 'INR')).toBe('₹1.00')
    expect(formatMoney(999_999_900, 'INR')).toBe('₹99,99,999.00')
    expect(formatMoney(10_000_000_000, 'INR')).toBe('₹10,00,00,000.00')
  })

  test('keeps the server and browser byte-identical (no ICU, no toFixed)', () => {
    // A float formatter could produce '₹1200000.5' or locale-dependent text.
    const amount = 1_200_000_50 // ₹12,00,000.50
    expect(formatMoney(amount, 'INR')).toBe('₹12,00,000.50')
    expect(formatMoney(amount, 'INR')).toBe(formatMoney(amount, 'INR'))
  })

  test('formats negative amounts with a leading minus (signed balances)', () => {
    expect(formatMoney(-1205_00, 'INR')).toBe('-₹1,205.00')
    expect(formatMoney(-5, 'INR')).toBe('-₹0.05')
  })

  test('uses a symbol map for known currencies and the code otherwise', () => {
    expect(formatMoney(1234_56, 'USD')).toBe('$1,234.56')
    expect(formatMoney(1234_56, 'EUR')).toBe('€1,234.56')
    expect(formatMoney(1234_56, 'JPY')).toBe('JPY 1,234.56')
  })

  test.each([
    { minor: 1000_00, text: '₹1,000.00' },
    { minor: 10_000_00, text: '₹10,000.00' }, // the grouping boundary at 5 digits
    { minor: 1_00_000_00, text: '₹1,00,000.00' }, // first 2-digit head group
    { minor: 1_50_000_00, text: '₹1,50,000.00' }, // PRD's example
    { minor: 1_00_00_000_00, text: '₹1,00,00,000.00' }, // 1 crore
    { minor: MAX_AMOUNT_MINOR, text: '₹9,00,00,00,00,00,000.00' }, // largest storable
  ])('formats $minor paise as $text', ({ minor, text }) => {
    expect(formatMoney(minor, 'INR')).toBe(text)
  })
})

describe('sumMinor', () => {
  test('adds safe integers exactly', () => {
    expect(sumMinor()).toBe(0)
    expect(sumMinor(1, 2, 3)).toBe(6)
    expect(sumMinor(1200_00, 50_25, 5)).toBe(125_030)
  })

  test('guards its inputs and its result with Number.isSafeInteger', () => {
    expect(() => sumMinor(1.5)).toThrow(/safe integer/)
    expect(() => sumMinor(Number.MAX_SAFE_INTEGER + 1)).toThrow(/safe integer/)
    expect(() => sumMinor(Number.MAX_SAFE_INTEGER, 1)).toThrow(/safe integer/)
    expect(() => sumMinor(Number.MIN_SAFE_INTEGER, -1)).toThrow(/safe integer/)
  })

  test('two maximum amounts overflow the safe range and throw', () => {
    expect(sumMinor(MAX_AMOUNT_MINOR)).toBe(9_000_000_000_000_000)
    expect(() => sumMinor(MAX_AMOUNT_MINOR, MAX_AMOUNT_MINOR)).toThrow(
      /safe integer/,
    )
  })
})
