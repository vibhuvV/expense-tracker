/**
 * Simulator Zod contracts (task 8.3, AC15.1) — client-safe, the single source
 * of truth for what the form may submit to the pure engine. Like every
 * feature contract, the RAW input travels as strings and the parse produces
 * the internal representation:
 *
 * - money fields arrive as rupee strings ("10,000") and parse to integer
 *   paise through parseAmount() (ADR-0005) — the one authoritative parse;
 * - the *Bps fields arrive as percentage strings ("12.5", at most two
 *   decimals) and parse to integer basis points (1250) — integer-exact like
 *   every rate this app compares (Architecture §5 allows float ratios only
 *   for display). Zero is legal; negatives are not. The names describe the
 *   PARSED values, exactly how the transaction contract names `amount` in
 *   paise.
 *
 * This feature has no server folder and no query cache: nothing is ever
 * saved (AC15.3) — the schema guards the browser→engine boundary only.
 */
import { z } from 'zod'

import {
  AmountParseError,
  parseAmount,
  type AmountParseFailure,
} from '../../lib/money'

/** Horizon bounds, suggested by the task brief: 1–50 years. */
export const MIN_YEARS = 1
export const MAX_YEARS = 50

/** 100 % in basis points — the cap for every percentage input. */
export const MAX_PERCENT_BPS = 10_000

/** Field messages for every parseAmount rejection (same copy as the ledger). */
const AMOUNT_MESSAGES: Record<AmountParseFailure, string> = {
  empty: 'Enter an amount.',
  sign: 'The amount must be positive.',
  format: 'Enter a number, like 1,250.50.',
  decimals: 'Use at most 2 decimals.',
  zero: 'Enter an amount greater than zero.',
  range: 'That amount is too large.',
}

/**
 * Required money field: the raw string parses through parseAmount() and no
 * other path — the refine carries the specific reason as the field message,
 * so parseAmount can never throw through Zod.
 */
const requiredAmount = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    try {
      parseAmount(value)
    } catch (error) {
      const reason = error instanceof AmountParseError ? error.reason : 'format'
      ctx.addIssue({ code: 'custom', message: AMOUNT_MESSAGES[reason] })
    }
  })
  .transform((value) => parseAmount(value))

/**
 * Field-level draft check for the optional amount — the RAW string, no
 * transform, so it doubles as the TanStack field validator without letting
 * a parse replace the form value (the transaction dialog's rationale).
 */
export const optionalAmountInput = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    if (value === '') return
    try {
      parseAmount(value)
    } catch (error) {
      const reason = error instanceof AmountParseError ? error.reason : 'format'
      ctx.addIssue({ code: 'custom', message: AMOUNT_MESSAGES[reason] })
    }
  })

/**
 * Optional money field: absent or empty means zero (the lump sum is
 * genuinely optional — AC15.1); a provided value obeys the same rules as
 * any amount, including "greater than zero".
 */
const optionalAmount = optionalAmountInput
  .default('')
  .transform((value) => (value === '' ? 0 : parseAmount(value)))

/**
 * "12.5" → 1250 bps, by string surgery only: whole part × 100 plus the
 * fraction padded to two digits. No float ever touches the value.
 */
function percentToBps(text: string): number {
  const [whole = '', fraction = ''] = text.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

/** A percentage with at most two decimals: digits, optionally one dot. */
const PERCENTAGE_PATTERN = /^\d{1,3}(?:\.\d{1,2})?$/

const percentageInput = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    if (value === '') {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a percentage, like 12.5.',
      })
    } else if (!PERCENTAGE_PATTERN.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Use at most 2 decimals, like 12.5.',
      })
    } else if (percentToBps(value) > MAX_PERCENT_BPS) {
      ctx.addIssue({
        code: 'custom',
        message: 'Use a percentage between 0 and 100.',
      })
    }
  })
  // Only reachable once every check above has passed.
  .transform(percentToBps)

/**
 * Every range check lives on the INPUT side of the pipe: the `.in` field
 * validators the form uses can only express input-side checks, so a check
 * written after the transform would silently vanish from the form. (The
 * years bound reads the number out of the raw string instead.)
 */
const yearsInput = z
  .string()
  .trim()
  .regex(/^\d+$/, 'Enter the number of years, like 10.')
  .refine((text) => {
    const years = Number(text)
    return years >= MIN_YEARS && years <= MAX_YEARS
  }, `Choose between ${MIN_YEARS} and ${MAX_YEARS} years.`)
  .transform(Number)

/**
 * The whole draft. `strictObject` so a typo'd field fails loudly instead of
 * silently simulating without an input (the transaction contract's stance).
 */
export const simulatorInputSchema = z.strictObject({
  /** The saving that lands every month, in paise once parsed. */
  monthlySaving: requiredAmount,
  /** One-time lump sum invested up front; empty/absent → 0. */
  lumpSum: optionalAmount,
  /** Whole years to project, 1–50. */
  years: yearsInput,
  /** Expected annual return, % string → basis points. */
  annualReturnBps: percentageInput,
  /** Annual inflation used to deflate to today's rupees, % string → bps. */
  inflationBps: percentageInput,
  /** Yearly raise of the monthly saving, % string → basis points. */
  annualStepUpBps: percentageInput,
})

/**
 * The raw draft as the form holds it: strings everywhere, every field
 * present (an empty lump sum MEANS none). A strict superset of the schema's
 * `z.input` shape, which leaves `lumpSum` optional — TanStack Form needs a
 * defined value for every field, so the form is typed against this.
 */
export type SimulatorDraft = {
  monthlySaving: string
  lumpSum: string
  years: string
  annualReturnBps: string
  inflationBps: string
  annualStepUpBps: string
}

/** The parsed input the pure engine consumes (paise + basis points). */
export type SimulatorInput = z.output<typeof simulatorInputSchema>

/**
 * The opening scenario (PRD's manual-verify case): ₹10,000 a month for
 * ten years at 12 % with 6 % inflation and no lump sum or step-up — the
 * page computes it before the user touches anything.
 */
export const DEFAULT_SIMULATOR_INPUT: SimulatorDraft = {
  monthlySaving: '10,000',
  lumpSum: '',
  years: '10',
  annualReturnBps: '12',
  inflationBps: '6',
  annualStepUpBps: '0',
}
