import { z } from 'zod'

import { parseSignedBalance } from './balance'
import { AmountParseError, parseAmount, type AmountParseFailure } from './money'

/** Field messages for every parseAmount rejection (AC3.6). */
const AMOUNT_MESSAGES: Record<AmountParseFailure, string> = {
  empty: 'Enter an amount.',
  sign: 'The amount must be positive.',
  format: 'Enter a number, like 1,250.50.',
  decimals: 'Use at most 2 decimals.',
  zero: 'Enter an amount greater than zero.',
  range: 'That amount is too large.',
}

/** Field messages for the parseSignedBalance rejections. */
const BALANCE_MESSAGES: Record<AmountParseFailure, string> = {
  empty: 'Enter a balance.',
  sign: 'Use a leading minus only for a negative balance, not an inner one.',
  format: 'Enter a number, like 1,250.50 or -1,250.50.',
  decimals: 'Use at most 2 decimals.',
  // Unreachable via parseSignedBalance (a zero balance is legitimate and
  // maps to 0) — kept so the message shape stays exhaustive for the type.
  zero: 'Enter a balance greater than zero.',
  range: 'That balance is too large.',
}

function moneyInput(
  parse: (text: string) => number,
  messages: Record<AmountParseFailure, string>,
) {
  return z.string().transform((value, ctx) => {
    try {
      return parse(value)
    } catch (error) {
      if (!(error instanceof AmountParseError)) throw error
      ctx.addIssue({ code: 'custom', message: messages[error.reason] })
      return z.NEVER
    }
  })
}

export const amountInput = moneyInput(parseAmount, AMOUNT_MESSAGES)
export const signedBalanceInput = moneyInput(
  parseSignedBalance,
  BALANCE_MESSAGES,
)
