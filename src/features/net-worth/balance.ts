/**
 * Signed balance parsing (task 7.1, AC10.2/AC10.3). Account balances are
 * SIGNED as entered — the stored sign IS the fact; a liability's balance is
 * the amount owed (positive when you owe, negative for a credit/overpay),
 * so the raw input may carry an optional leading `+`/`-`. The
 * magnitude is still parsed exactly once through parseAmount() (ADR-0005:
 * string arithmetic only, never floats); this wrapper only strips and
 * re-applies the sign.
 *
 * A balance of exactly zero is legitimate here (a paid-off loan, an empty
 * wallet), unlike transaction amounts — parseAmount's 'zero' rejection is
 * caught and mapped to 0. Everything else re-throws with parseAmount's own
 * reason, so the contract layer maps it to the same field messages.
 */
import { AmountParseError, parseAmount } from '../../lib/money'

export function parseSignedBalance(text: string): number {
  if (typeof text !== 'string') {
    throw new AmountParseError('format', 'Enter a number, like -1,250.50.')
  }
  const trimmed = text.trim()
  if (trimmed === '') throw new AmountParseError('empty', 'Enter a balance.')
  // One optional leading sign; a '-' anywhere else stays in the magnitude
  // string and parseAmount rejects it with 'sign' as usual.
  const negative = trimmed.startsWith('-')
  const magnitude = negative ? trimmed.slice(1) : trimmed.replace(/^\+/, '')
  // A lone sign ("-") carries no amount: the empty-field message fits best.
  if (magnitude.trim() === '') {
    throw new AmountParseError('empty', 'Enter a balance.')
  }
  try {
    const minor = parseAmount(magnitude)
    return negative ? -minor : minor
  } catch (error) {
    // Only the zero rejection changes meaning for balances; every other
    // reason (format, decimals, range, sign) propagates unchanged.
    if (error instanceof AmountParseError && error.reason === 'zero') {
      return 0 // "-0" and "+0" both land here; zero has no sign
    }
    throw error
  }
}
