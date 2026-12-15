/**
 * Savings goals Zod contracts (task 6.3, AC11.1–AC11.3, ADR-0009/0010) —
 * client-safe: the boundary's single source of truth for data crossing
 * between the browser and server/functions.ts. Types come from `z.infer`
 * only.
 *
 * Money: the raw amount arrives as a STRING and is parsed once through
 * parseAmount() (ADR-0005) — the same wire shape as transactions/budgets.
 * Entry amounts are positive on the wire; the SERVICE decides the sign
 * (add → +paise, withdraw → −paise), so the browser never sends ±.
 * The status enum derives from ./contracts (recurring pattern).
 */
import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'
import {
  AmountParseError,
  parseAmount,
  type AmountParseFailure,
} from '../../lib/money'
import { GOAL_STATUSES } from './contracts'

export const goalStatusSchema = z.enum(GOAL_STATUSES)
export type GoalStatus = z.infer<typeof goalStatusSchema>

/** Field messages for every parseAmount rejection (same copy as AC3.6). */
const AMOUNT_MESSAGES: Record<AmountParseFailure, string> = {
  empty: 'Enter an amount.',
  sign: 'The amount must be positive.',
  format: 'Enter a number, like 1,250.50.',
  decimals: 'Use at most 2 decimals.',
  zero: 'Enter an amount greater than zero.',
  range: 'That amount is too large.',
}

const amountInput = z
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

const noNullByte = /^[^\0]*$/u

const name = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(40, 'Use 40 characters or fewer.')
  .regex(noNullByte, 'Enter a valid name.')

const notesInput = z
  .string()
  .trim()
  .max(500, 'Use 500 characters or fewer.')
  .regex(noNullByte, 'Enter a valid note.')
  // An empty note stores as NULL (same column shape as "never had one").
  .transform((value) => (value === '' ? null : value))

const dateInput = z
  .string()
  .refine(isIsoDate, 'Enter a real date in YYYY-MM-DD format.')

/**
 * A goal with its live progress (AC11.1) — `savedMinor` is the signed SUM
 * of the goal's entries in the goal's currency (never summed across
 * currencies: entries carry no currency of their own). `required` is null
 * when no target date exists or it is today/past (see progress.ts).
 */
export const goalDto = z.object({
  id: z.string(),
  name: z.string(),
  status: goalStatusSchema,
  /** Integer paise (ADR-0005) — a safe integer on the wire. */
  targetMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  currency: z.string().length(3),
  targetDate: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.').nullable(),
  savedMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  remainingMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  /** saved / target as a float (0.25 = 25 %); display-only. */
  progressPercent: z.number(),
  requiredMonthlySavingMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger)
    .nullable(),
  entryCount: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type GoalDto = z.infer<typeof goalDto>

export const createGoalInput = z.strictObject({
  name,
  target: amountInput,
  targetDate: dateInput.optional(),
})
export type CreateGoalInput = z.infer<typeof createGoalInput>

/**
 * Edit (AC11.1): every field optional; omitted fields keep their value,
 * provided ones replace it — `targetDate: null` CLEARS the date.
 */
export const updateGoalInput = z
  .strictObject({
    id: z.uuid(),
    name: name.optional(),
    target: amountInput.optional(),
    targetDate: dateInput.nullable().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.target !== undefined ||
      data.targetDate !== undefined,
    'Provide at least one change to make.',
  )
export type UpdateGoalInput = z.infer<typeof updateGoalInput>

/** Target for archive and achieve. */
export const goalIdInput = z.strictObject({ id: z.uuid() })
export type GoalIdInput = z.infer<typeof goalIdInput>

/**
 * Add funds / withdraw (AC11.1). `amount` is ALWAYS the positive moved
 * amount on the wire — the withdraw server function negates it server-side,
 * so the sign decision never depends on client input.
 */
export const goalEntryInput = z.strictObject({
  goalId: z.uuid(),
  amount: amountInput,
  date: dateInput,
  note: notesInput.optional(),
})
export type GoalEntryInput = z.infer<typeof goalEntryInput>
