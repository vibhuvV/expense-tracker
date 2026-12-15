/**
 * Transactions Zod contracts (ADR-0009 appendix, ADR-0010) — client-safe:
 * the boundary's single source of truth for data crossing between the
 * browser and server/functions.ts. Types come from `z.infer` only.
 *
 * Money: the raw amount arrives as a STRING and is parsed once through
 * parseAmount() (ADR-0005) — the schema is the only place that turns text
 * into paise, so the wire never carries floats. Dates are validated as real
 * calendar days with isIsoDate (ADR-0006).
 */
import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'
import {
  AmountParseError,
  parseAmount,
  type AmountParseFailure,
} from '../../lib/money'

export const transactionKindSchema = z.enum(['expense', 'income'])
export type TransactionKind = z.infer<typeof transactionKindSchema>

/** Category fields embedded in a transaction DTO for list rendering. */
export const categorySnapshotDto = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  icon: z.string(),
})
export type CategorySnapshot = z.infer<typeof categorySnapshotDto>

/**
 * A transaction as the client sees it. `category` is an embedded snapshot
 * (not a lookup): category deletes are RESTRICTed while referenced, so it is
 * always present in practice — nullable only for defensive typing.
 * `isRecurring` is false until Phase 4 links rows to recurring rules.
 */
export const transactionDto = z.object({
  id: z.string(),
  kind: transactionKindSchema,
  /** Integer paise (ADR-0005) — a safe integer on the wire, never a float. */
  amountMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  currency: z.string().length(3),
  date: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  categoryId: z.string(),
  category: categorySnapshotDto.nullable(),
  /** Tag names, case-preserving, sorted case-insensitively. */
  tags: z.array(z.string()),
  notes: z.string().max(500).nullable(),
  isRecurring: z.boolean(),
  deletedAt: z.iso.datetime().nullable(),
  /** ISO 8601 timestamps — serialisable across the server-function wire. */
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type TransactionDto = z.infer<typeof transactionDto>

export const transactionPageDto = z.object({
  items: z.array(transactionDto),
  /** Cursor for the next page, or null when this was the last one. */
  nextCursor: z.string().nullable(),
})
export type TransactionPage = z.infer<typeof transactionPageDto>

/** One history entry (AC3.5): what changed, field by field. */
export const revisionActionSchema = z.enum([
  'create',
  'update',
  'delete',
  'restore',
])
export type RevisionAction = z.infer<typeof revisionActionSchema>

/** Every value a revision diff may carry: scalar, null, or a scalar array. */
export type RevisionValue = string | number | boolean | null | string[]
const revisionValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
])

export const revisionDto = z.object({
  id: z.string(),
  action: revisionActionSchema,
  /** { [field]: { before, after } } — create fills `after` only. */
  diff: z.record(
    z.string(),
    z.object({ before: revisionValue, after: revisionValue }),
  ),
  createdAt: z.iso.datetime(),
})
export type RevisionDto = z.infer<typeof revisionDto>

const noNullByte = /^[^\0]*$/u

/** Field messages for every parseAmount rejection (AC3.6). */
const AMOUNT_MESSAGES: Record<AmountParseFailure, string> = {
  empty: 'Enter an amount.',
  sign: 'The amount must be positive.',
  format: 'Enter a number, like 1,250.50.',
  decimals: 'Use at most 2 decimals.',
  zero: 'Enter an amount greater than zero.',
  range: 'That amount is too large.',
}

/**
 * Raw string in → integer paise out. The refine carries the specific
 * AmountParseError reason as the field message; the transform runs only
 * after the check passes, so parseAmount can never throw through Zod.
 */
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

/** A real calendar day (2026-02-30 is rejected), kept as the ISO string. */
const dateInput = z
  .string()
  .refine(isIsoDate, 'Enter a real date in YYYY-MM-DD format.')

const notesInput = z
  .string()
  .trim()
  .max(500, 'Use 500 characters or fewer.')
  .regex(noNullByte, 'Enter a valid note.')
  // An empty note stores as NULL (same column shape as "never had one").
  .transform((value) => (value === '' ? null : value))

const tagEntry = z
  .string()
  .trim()
  .min(1, 'Tags cannot be empty.')
  .max(30, 'Use 30 characters or fewer per tag.')
  .regex(noNullByte, 'Enter a valid tag.')
const tagsInput = z.array(tagEntry).max(10, 'Use at most 10 tags.')

const monthInput = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Use the YYYY-MM month format.')

/** Add-transaction input (AC3.1). `amount` is the RAW user string. */
export const createTransactionInput = z.strictObject({
  kind: transactionKindSchema,
  amount: amountInput,
  date: dateInput,
  categoryId: z.uuid(),
  notes: notesInput.optional(),
  tags: tagsInput.default([]),
})
export type CreateTransactionInput = z.infer<typeof createTransactionInput>

/**
 * Edit input (AC3.3): every field optional; omitted fields keep their
 * value, provided ones replace it (`tags: []` clears tags, `notes: ''`
 * clears the note — null is rejected by the string schema). Kind is
 * immutable — changing it would break the category-kind invariant.
 */
export const updateTransactionInput = z
  .strictObject({
    id: z.uuid(),
    amount: amountInput.optional(),
    date: dateInput.optional(),
    categoryId: z.uuid().optional(),
    notes: notesInput.optional(),
    tags: tagsInput.optional(),
  })
  .refine(
    (data) =>
      data.amount !== undefined ||
      data.date !== undefined ||
      data.categoryId !== undefined ||
      data.notes !== undefined ||
      data.tags !== undefined,
    'Provide at least one change to make.',
  )
export type UpdateTransactionInput = z.infer<typeof updateTransactionInput>

/** Target for softDelete, restore, purge and listRevisions. */
export const transactionIdInput = z.strictObject({ id: z.uuid() })
export type TransactionIdInput = z.infer<typeof transactionIdInput>

/**
 * List filters (AC3.8, AC12.2). Wire contract for the filter bar — task 8.2
 * (CSV export) must reuse it verbatim so the list and the export never
 * drift (see ParsedListFilters / parseListFilters):
 *
 * - Time window: `month=YYYY-MM` XOR an explicit `from`/`to` range of real
 *   calendar days — sending both is VALIDATION. Both range bounds are
 *   INCLUSIVE calendar days; each endpoint may arrive alone as a one-sided
 *   range ("from X onwards" / "until Y").
 * - Amount bounds `amountMin`/`amountMax` arrive as RAW rupee strings from
 *   the URL and are parsed ONCE through parseAmount() into paise — the same
 *   one-authoritative-parse rule as createTransactionInput (ADR-0005).
 *   Both bounds are INCLUSIVE (`amount >= min AND amount <= max`); like
 *   every amount in the app they must be > 0, so "0" is rejected.
 * - Categories: `categoryId` (singular deep-link alias, unchanged) and
 *   `categoryIds` (up to 10) fold into ONE SQL IN-list — a union, not an
 *   intersection, so the alias keeps its exact old meaning when sent alone.
 * - `tags` is AND semantics — the transaction must carry every listed tag
 *   (matched case-insensitively).
 * - `q` is a case-insensitive contains across notes, tag names and the
 *   category name (AC12.3); the LIKE wildcards `%`, `_` and `\` are literal
 *   text — escaping lives in lib/like.ts, tested in tests/unit.
 * - `recurring` filters generated rows (Phase 4 fills them; false = manual
 *   only). Trash rows are never listed here.
 */
export const listQuery = z
  .strictObject({
    month: monthInput.optional(),
    kind: transactionKindSchema.optional(),
    categoryId: z.uuid().optional(),
    categoryIds: z
      .array(z.uuid())
      .max(10, 'Filter by at most 10 categories.')
      .optional(),
    tags: z.array(z.string().trim().min(1).max(30)).max(10).optional(),
    amountMin: amountInput.optional(),
    amountMax: amountInput.optional(),
    from: dateInput.optional(),
    to: dateInput.optional(),
    q: z.string().trim().max(100).optional(),
    recurring: z.boolean().optional(),
    cursor: z.string().optional(),
    pageSize: z.number().int().min(1).max(100).default(50),
  })
  .superRefine((data, ctx) => {
    // Competing time windows: a month and an explicit range cannot both
    // filter one list. The issue lands on `month` (the older param) so the
    // filter bar can clear it inline.
    if (
      data.month !== undefined &&
      (data.from !== undefined || data.to !== undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['month'],
        message: 'Filter by a month or a date range — not both.',
      })
    }
    // ISO day strings compare chronologically as plain text (ADR-0006).
    if (
      data.from !== undefined &&
      data.to !== undefined &&
      data.from > data.to
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'The end date must be on or after the start date.',
      })
    }
    if (
      data.amountMin !== undefined &&
      data.amountMax !== undefined &&
      data.amountMin > data.amountMax
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['amountMax'],
        message: 'The maximum amount must be at least the minimum.',
      })
    }
  })
/**
 * The RAW wire shape (what the browser sends): amount bounds are still
 * rupee strings and `pageSize` may be absent. client/queries.ts and the
 * filter bar route build their URL params against THIS type.
 */
export type ListQuery = z.input<typeof listQuery>

/**
 * The PARSED list filters (z.output): raw rupee strings have become integer
 * paise, dates are validated ISO days and every cross-field rule has held.
 * This is the reuse contract for task 8.2 — the CSV route parses URL
 * filters with the SAME `listQuery` (or the service's `parseListFilters`)
 * and then reads rows with exactly the list's filter semantics.
 */
export type ParsedListFilters = z.output<typeof listQuery>

/** Trash page: newest deletion first, same cursor mechanics. */
export const trashQuery = z.strictObject({
  cursor: z.string().optional(),
  pageSize: z.number().int().min(1).max(100).default(50),
})
export type TrashQuery = z.infer<typeof trashQuery>

export const spendingSummary = z.object({
  today: z.int().nonnegative(),
  lastSevenDays: z.int().nonnegative(),
  currency: z.literal('INR'),
})
