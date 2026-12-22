/**
 * Money foundations (ADR-0005): one representation end to end — integer
 * paise. Parsing works on STRINGS only and never multiplies floats;
 * formatting uses integer arithmetic with Indian digit grouping so the
 * server and the browser render byte-identical text (no ICU, no toFixed).
 *
 * TypeScript never sees the JS `bigint` type: amounts are plain numbers
 * guarded by Number.isSafeInteger (Postgres `bigint` columns arrive as
 * numbers through the driver's INT8 parser, which must throw above 2^53).
 */

/** Why parseAmount rejected an input; drives the field message in schemas. */
export type AmountParseFailure =
  | 'empty' // '' or whitespace only
  | 'sign' // negative amounts are meaningless here
  | 'format' // not a number in a recognised shape
  | 'decimals' // more than two decimal places
  | 'zero' // amounts must be greater than zero
  | 'range' // outside the safe integer range

export class AmountParseError extends Error {
  readonly reason: AmountParseFailure

  constructor(reason: AmountParseFailure, message: string) {
    super(message)
    this.name = 'AmountParseError'
    this.reason = reason
  }
}

/** Hard ceiling for one amount in paise — far below 2^53 (ADR-0005). */
export const MAX_AMOUNT_MINOR = 9_000_000_000_000_000

/**
 * `₹1,20,000` / `1,200,000` / `1500.5` / `0.75` — optional single ₹ symbol
 * either side, 2–3 digit comma groups (Indian or western), at most two
 * decimals. A group count of 1 with 4+ digits (`1,2000`) is malformed, not
 * a grouping this app recognises.
 */
const AMOUNT_PATTERN =
  /^(?:₹\s*)?(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?(?:\s*₹)?$/

/** Numbers that "look right" but carry 3+ decimals get their own message. */
const TOO_MANY_DECIMALS_PATTERN = /^(?:₹\s*)?\d[\d,]*\.\d{3,}$/

/**
 * Parses user input into integer paise. String input only (types enforce it;
 * a non-string is a programmer error and is rejected at runtime too).
 * Throws AmountParseError with a `reason` for every rejected input.
 */
export function parseAmount(text: string): number {
  if (typeof text !== 'string') {
    throw new AmountParseError('format', 'Enter a number, like 1,250.50.')
  }
  const trimmed = text.trim()
  if (trimmed === '') {
    throw new AmountParseError('empty', 'Enter an amount.')
  }
  // Any '-' means a negative was typed; reject before the pattern can't see it.
  if (trimmed.includes('-')) {
    throw new AmountParseError('sign', 'The amount must be positive.')
  }
  if (TOO_MANY_DECIMALS_PATTERN.test(trimmed)) {
    throw new AmountParseError('decimals', 'Use at most 2 decimals.')
  }

  const match = AMOUNT_PATTERN.exec(trimmed)
  if (!match) {
    throw new AmountParseError('format', 'Enter a number, like 1,250.50.')
  }

  const integerDigits = match[1]?.replaceAll(',', '') ?? ''
  // '5' → 50 paise, '' → 0. Pure string padding; no float multiplication.
  const paise = Number((match[2] ?? '').padEnd(2, '0'))
  // >13 rupee digits would make Number() exact only below 2^53 after ×100 —
  // reject by length first so every later arithmetic step stays exact.
  if (
    integerDigits.length > 13 ||
    integerDigits.length + 2 > String(MAX_AMOUNT_MINOR).length
  ) {
    throw new AmountParseError('range', 'That amount is too large.')
  }
  const minor = Number(integerDigits) * 100 + paise
  if (!Number.isSafeInteger(minor) || minor > MAX_AMOUNT_MINOR) {
    throw new AmountParseError('range', 'That amount is too large.')
  }
  if (minor === 0) {
    throw new AmountParseError('zero', 'Enter an amount greater than zero.')
  }
  return minor
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
}

/**
 * Indian digit grouping with integer math: the last 3 digits stay together,
 * every earlier group has 2 digits (en-IN style). `30` → `30`,
 * `300000` → `3,00,000`, `300000000` → `30,00,00,000`.
 */
function groupIndianDigits(digits: string): string {
  if (digits.length <= 3) return digits
  const tail = digits.slice(-3)
  const head = digits.slice(0, -3)
  const groups: string[] = []
  let rest = head
  while (rest.length > 2) {
    groups.unshift(rest.slice(-2))
    rest = rest.slice(0, -2)
  }
  return [rest, ...groups, tail].filter(Boolean).join(',')
}

/**
 * Formats integer minor units as a display string, e.g. `₹1,20,000.00`.
 * Known currencies use their symbol; anything else prints the ISO code and
 * a space. Negative amounts (signed balances) get a leading minus.
 * Deterministic in every runtime — never Intl, never toFixed.
 */
export function formatMoney(amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError(
      `formatMoney() expects a safe integer amount, got ${String(amountMinor)}`,
    )
  }
  const sign = amountMinor < 0 ? '-' : ''
  const abs = Math.abs(amountMinor)
  const rupees = Math.trunc(abs / 100)
  const paise = String(abs % 100).padStart(2, '0')
  const symbol = CURRENCY_SYMBOLS[currency] ?? `${currency} `
  return `${sign}${symbol}${groupIndianDigits(String(rupees))}.${paise}`
}

/**
 * Integer minor units as PLAIN decimal text, e.g. `123450` → `1234.50`,
 * `30000000000` → `300000000.00` (task 8.2, AC13.1/AC13.4): no currency
 * symbol, no digit grouping — the exact-amount shape a spreadsheet expects
 * in a CSV Amount column. Same integer arithmetic as formatMoney; negative
 * amounts (signed balances) get a leading minus.
 */
export function formatMinorAsDecimal(amountMinor: number): string {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError(
      `formatMinorAsDecimal() expects a safe integer amount, got ${String(amountMinor)}`,
    )
  }
  const sign = amountMinor < 0 ? '-' : ''
  const abs = Math.abs(amountMinor)
  const rupees = Math.trunc(abs / 100)
  const paise = String(abs % 100).padStart(2, '0')
  return `${sign}${rupees}.${paise}`
}

/**
 * Adds amounts (or any minor-unit numbers) with a safe-integer guard on
 * every input and on the running total, so an overflow throws instead of
 * silently rounding (Architecture §5).
 */
export function sumMinor(...values: number[]): number {
  let total = 0
  for (const value of values) {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(
        `sumMinor() expects safe integer inputs, got ${String(value)}`,
      )
    }
    total += value
    if (!Number.isSafeInteger(total)) {
      throw new RangeError('The sum of amounts left the safe integer range.')
    }
  }
  return total
}

/* --------------------------------------------------------------------- *
 * Exact scaling (moved here from the health score for BUD-01, whose
 * monthly funding divides a limit by 12 — the health score re-exports
 * mulDivRound so its callers and tests are untouched).
 * --------------------------------------------------------------------- */

/** Exact product, throwing when it would leave the safe integer range. */
export function mulGuard(a: number, b: number): number {
  const product = a * b
  if (!Number.isSafeInteger(product)) {
    throw new RangeError(
      `multiplication left the safe integer range: ${String(a)} × ${String(b)}`,
    )
  }
  return product
}

/**
 * round((amount × num) ÷ den) in exact integers — the frequency
 * conversion's building block (health score) and the monthly funding
 * split's (budgets, BUD-01). Splits amount into quotient and remainder
 * so no intermediate exceeds the safe range; throws if the RESULT does
 * (same philosophy as sumMinor: overflow throws, never silently rounds).
 */
export function mulDivRound(amount: number, num: number, den: number): number {
  if (!Number.isSafeInteger(amount) || den <= 0) {
    throw new RangeError(
      'mulDivRound expects a safe integer amount and a positive denominator',
    )
  }
  const whole = Math.floor(amount / den)
  const remainder = amount % den
  const scaled = mulGuard(whole, num) + Math.round((remainder * num) / den)
  if (!Number.isSafeInteger(scaled)) {
    throw new RangeError('The scaled amount left the safe integer range.')
  }
  return scaled
}
