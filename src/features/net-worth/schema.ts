/**
 * Net worth Zod contracts (task 7.1, AC10.1–AC10.6) — client-safe: the
 * boundary's single source of truth for data crossing between the browser
 * and server/functions.ts. Types come from `z.infer` only.
 *
 * Money: balances arrive as STRINGS with an optional leading `+`/`-` and are
 * parsed once through parseAmount() via parseSignedBalance (ADR-0005) —
 * balances are SIGNED as entered (zero legitimate), unlike transaction
 * amounts; a liability's balance is the amount owed (positive when you owe,
 * negative only for a credit). The enums derive from ./contracts (recurring
 * pattern), so the pgEnums and these schemas share one union.
 */
import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'
import { AmountParseError, type AmountParseFailure } from '../../lib/money'
import { ACCOUNT_KINDS, ACCOUNT_TYPES } from './contracts'
import { parseSignedBalance } from './balance'

const monthInput = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Use the YYYY-MM month format.')

export const accountTypeSchema = z.enum(ACCOUNT_TYPES)
export type AccountType = z.infer<typeof accountTypeSchema>

export const accountKindSchema = z.enum(ACCOUNT_KINDS)
export type AccountKind = z.infer<typeof accountKindSchema>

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

/**
 * Raw signed string in → integer paise out. The refine carries the specific
 * rejection reason as the field message; the transform runs only after the
 * check passes (the budgets/transactions double-parse shape).
 */
const signedBalanceInput = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    try {
      parseSignedBalance(value)
    } catch (error) {
      const reason = error instanceof AmountParseError ? error.reason : 'format'
      ctx.addIssue({ code: 'custom', message: BALANCE_MESSAGES[reason] })
    }
  })
  .transform((value) => parseSignedBalance(value))

/** Integer paise on the wire — always a safe integer. */
const minorNumber = z
  .number()
  .int()
  .refine(Number.isSafeInteger, 'Amount is not a safe integer.')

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

const accountId = z.uuid()

// ---------------------------------------------------------------------------
// DTOs (reads)
// ---------------------------------------------------------------------------

/** One account as written (create/update/archive return). */
export const accountDto = z.object({
  id: z.string(),
  name: z.string(),
  type: accountTypeSchema,
  kind: accountKindSchema,
  currency: z.string().length(3),
  sortOrder: z.number().int(),
  notes: z.string().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type AccountDto = z.infer<typeof accountDto>

/** One account plus its as-of-now balance (Architecture §8 latest snapshot). */
export const accountWithBalanceDto = accountDto.extend({
  /** Latest snapshot ≤ today; null when the account has no snapshot yet. */
  currentBalanceMinor: minorNumber.nullable(),
  lastSnapshotDate: z
    .string()
    .refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.')
    .nullable(),
})
export type AccountWithBalance = z.infer<typeof accountWithBalanceDto>

/**
 * Per-currency totals (AC10.3) — NEVER summed across currencies (ADR-0005).
 * `liabilitiesMinor` is the SIGNED sum of liability-kind balances AS ENTERED
 * (positive when owed, negative for a credit) and `netMinor` =
 * assetsMinor − liabilitiesMinor; no absolute values.
 */
export const currencyTotalsDto = z.object({
  currency: z.string().length(3),
  assetsMinor: minorNumber,
  liabilitiesMinor: minorNumber,
  netMinor: minorNumber,
})
export type CurrencyTotals = z.infer<typeof currencyTotalsDto>

/** The accounts page read model (server fn listNetWorthAccounts). */
export const netWorthCurrentDto = z.object({
  /** The "today" the balances were read as-of (the user's zone, ADR-0006). */
  asOfDate: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  accounts: z.array(accountWithBalanceDto),
  /** Archived accounts are excluded from these totals but stay in accounts[]. */
  totals: z.array(currencyTotalsDto),
})
export type NetWorthCurrent = z.infer<typeof netWorthCurrentDto>

/** One chart point: a month's as-of per-currency totals (AC10.4). */
export const seriesPointDto = z.object({
  month: monthInput,
  totals: z.array(currencyTotalsDto),
})
export type SeriesPoint = z.infer<typeof seriesPointDto>

/** The chart read model (server fn getNetWorthSeries). */
export const netWorthSeriesDto = z.object({
  /**
   * Months WITH data, ascending: the axis starts at the first month in
   * which any snapshot falls on or before that month's end (clamped at
   * today), so months before an account existed contribute nothing.
   */
  points: z.array(seriesPointDto),
})
export type NetWorthSeries = z.infer<typeof netWorthSeriesDto>

/** One snapshot row for the history table, with the account's name. */
export const snapshotDto = z.object({
  accountId,
  accountName: z.string(),
  asOfDate: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  balanceMinor: minorNumber,
  currency: z.string().length(3),
  createdAt: z.iso.datetime(),
})
export type SnapshotDto = z.infer<typeof snapshotDto>

// ---------------------------------------------------------------------------
// Inputs (writes and read filters)
// ---------------------------------------------------------------------------

/**
 * AC10.1: add an account. Currency is NOT input — iteration 1 is
 * single-currency (INR, the service's default), the same contract as
 * budgets; the column is ready for a currency picker later.
 */
export const createAccountInput = z.strictObject({
  name,
  type: accountTypeSchema,
  kind: accountKindSchema,
  notes: notesInput.optional(),
})
export type CreateAccountInput = z.infer<typeof createAccountInput>

/**
 * AC10.1: rename / re-classify / edit notes. Every field optional; omitted
 * fields keep their value, `notes: null` clears it. At least one field must
 * be given.
 */
export const updateAccountInput = z
  .strictObject({
    id: accountId,
    name: name.optional(),
    type: accountTypeSchema.optional(),
    kind: accountKindSchema.optional(),
    notes: notesInput.nullable().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.type !== undefined ||
      data.kind !== undefined ||
      data.notes !== undefined,
    'Nothing to change.',
  )
export type UpdateAccountInput = z.infer<typeof updateAccountInput>

/** AC10.1: soft-archive an account (its history stays in every view). */
export const archiveAccountInput = z.strictObject({ id: accountId })
export type ArchiveAccountInput = z.infer<typeof archiveAccountInput>

/** One account's balance inside a save-snapshots call. */
export const balanceEntryInput = z.strictObject({
  accountId,
  balance: signedBalanceInput,
})
export type BalanceEntryInput = z.infer<typeof balanceEntryInput>

/**
 * AC10.2: the "Update balances" form — one date and a balance per account,
 * saved in ONE call. `asOfDate` is optional and defaults to today (the
 * user's zone, computed server-side); past dates may be entered or
 * corrected. Future dates are accepted too: every read model is as-of, so
 * a future snapshot never leaks into current totals — and far-past dates
 * are allowed for back-filling history.
 */
export const saveSnapshotsInput = z.strictObject({
  asOfDate: dateInput.optional(),
  balances: z.array(balanceEntryInput).min(1, 'Enter at least one balance.'),
})
export type SaveSnapshotsInput = z.infer<typeof saveSnapshotsInput>

/** The upsert result: how many rows the save created vs overwrote. */
export const saveSnapshotsResultDto = z.object({
  asOfDate: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  created: z.number().int(),
  updated: z.number().int(),
  /** Entries whose re-save matched the stored snapshot byte-for-byte. */
  unchanged: z.number().int(),
})
export type SaveSnapshotsResult = z.infer<typeof saveSnapshotsResultDto>

/** Chart range: whole months of history back from today. 1–120. */
export const seriesQueryInput = z.strictObject({
  months: z.number().int().min(1).max(120).optional(),
})
export type SeriesQueryInput = z.infer<typeof seriesQueryInput>

/** History table size cap (newest first). */
export const snapshotsListInput = z.strictObject({
  limit: z.number().int().min(1).max(200).optional(),
})
export type SnapshotsListInput = z.infer<typeof snapshotsListInput>
