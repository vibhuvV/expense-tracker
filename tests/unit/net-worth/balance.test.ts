/**
 * Signed balance parsing (task 7.1, AC10.2/AC10.3): an optional leading
 * sign around parseAmount's exact string arithmetic; zero balances are
 * legitimate (paid-off loan), everything else follows parseAmount's
 * rejection reasons.
 */
import { describe, expect, test } from 'vitest'

import { AmountParseError } from '../../../src/lib/money'
import { parseSignedBalance } from '../../../src/features/net-worth/balance'

function reasonOf(text: string): string {
  try {
    parseSignedBalance(text)
  } catch (error) {
    if (error instanceof AmountParseError) return error.reason
    throw error
  }
  throw new Error(`expected "${text}" to be rejected`)
}

describe('parseSignedBalance: positive and negative', () => {
  test('plain amounts parse as positive paise', () => {
    expect(parseSignedBalance('1,250.50')).toBe(125_050)
    // ₹3,00,00,000 (3 crore rupees) = 3,000,000,000 paise.
    expect(parseSignedBalance('₹3,00,00,000.00')).toBe(3_000_000_000)
  })

  test('a leading minus makes the balance negative', () => {
    expect(parseSignedBalance('-1,250.50')).toBe(-125_050)
    expect(parseSignedBalance('- 500')).toBe(-50_000) // whitespace after sign
  })

  test('a leading plus is accepted and dropped', () => {
    expect(parseSignedBalance('+1,250.50')).toBe(125_050)
  })

  test('zero is legitimate for a balance, with or without a sign', () => {
    expect(parseSignedBalance('0')).toBe(0)
    expect(parseSignedBalance('0.00')).toBe(0)
    expect(parseSignedBalance('-0')).toBe(0)
    expect(parseSignedBalance('+0.00')).toBe(0)
  })
})

describe('parseSignedBalance: rejections keep parseAmount reasons', () => {
  test('empty input', () => {
    expect(reasonOf('')).toBe('empty')
    expect(reasonOf('   ')).toBe('empty')
    expect(reasonOf('-')).toBe('empty') // sign with nothing left
  })

  test('format and decimals', () => {
    expect(reasonOf('abc')).toBe('format')
    expect(reasonOf('1.234')).toBe('decimals')
    expect(reasonOf('1,2000')).toBe('format')
  })

  test('a minus that is not leading stays a sign rejection', () => {
    expect(reasonOf('100-50')).toBe('sign')
  })

  test('range', () => {
    expect(reasonOf('99,999,999,999,999,999')).toBe('range')
  })
})
