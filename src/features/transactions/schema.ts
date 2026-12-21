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
import { amountInput } from '../../lib/money-input'
import { paymentIssues } from './payment-rules'

/** `transfer` is a card repayment from Cash & Bank (ADR-0018). */
export const transactionKindSchema = z.enum(['expense', 'income', 'transfer'])
export const reportingFilterSchema = z.enum(['spending', 'investment'])
export const reportingClassificationSchema = z.enum([
  ...reportingFilterSchema.options,
  'income',
  'transfer',
])
export type TransactionKind = z.infer<typeof transactionKindSchema>

/** Cash & Bank is the built-in default; a card is one of the user's cards. */
const paymentMethod = z.enum(['cash_bank', 'card'])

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
 * present for every income and expense row — null only for repayments
 * (`kind: 'transfer'`), which never have a category (ADR-0018).
 *
 * Payment fields are always sent (ADR-0018): `paymentMethod` is null only
 * for a legacy expense whose method was never assigned (the UI calls it
 * "unknown" and asks the user to review it); `cardId`/`cardName` are null
 * for Cash & Bank and unknown rows; `isRefund` is true only for a card
 * refund, which reduces spending on its receipt date.
 */
export const transactionDto = z.object({
  id: z.string(),
  kind: transactionKindSchema,
  reportingClassification: reportingClassificationSchema,
  /** Integer paise (ADR-0005) — a safe integer on the wire, never a float. */
  amountMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  currency: z.string().length(3),
  date: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  /** Null only for repayments. */
  categoryId: z.string().nullable(),
  paymentMethod: paymentMethod.nullable(),
  cardId: z.string().nullable(),
  /** The card's current name; archived cards keep theirs. */
  cardName: z.string().nullable(),
  isRefund: z.boolean(),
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

/**
 * The original income/expense entry contract (AC3.1). `amount` is the RAW
 * user string. The live write boundary is `createPaymentTransactionInput`
 * below; this object stays because the entry forms build their field
 * validators from its shapes, and both contracts share these exact fields.
 */
export const createTransactionInput = z.strictObject({
  kind: z.enum(['expense', 'income']),
  amount: amountInput,
  date: dateInput,
  categoryId: z.uuid(),
  notes: notesInput.optional(),
  tags: tagsInput.default([]),
})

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
    /**
     * Payment fields (ADR-0018) follow the same "omitted = keep" rule, so an
     * unrelated edit never assigns a method to a legacy unknown row.
     * `cardId: null` clears the card (Cash & Bank); the service checks the
     * resulting combination against the payment matrix.
     */
    paymentMethod: paymentMethod.optional(),
    cardId: z.uuid().nullable().optional(),
    isRefund: z.boolean().optional(),
    categoryId: z.uuid().optional(),
    notes: notesInput.optional(),
    tags: tagsInput.optional(),
  })
  .refine(
    (data) =>
      data.amount !== undefined ||
      data.date !== undefined ||
      data.paymentMethod !== undefined ||
      data.cardId !== undefined ||
      data.isRefund !== undefined ||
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
 * - `q` is a case-insensitive contains across notes, tag names, the
 *   category name and the card name (AC12.3); the LIKE wildcards `%`, `_`
 *   and `\` are literal text — escaping lives in lib/like.ts, tested in
 *   tests/unit.
 * - `recurring` filters generated rows (Phase 4 fills them; false = manual
 *   only). Trash rows are never listed here.
 * - Payment filters (ADR-0018): `kind` also accepts `transfer` (a card
 *   repayment); `paymentMethod` is one of the three buckets `cash_bank`,
 *   `card` or `unknown` (a legacy expense with no method yet) and `cardId`
 *   keeps only rows paid with, or repaying, that card. Trash and the CSV
 *   export reuse this whole contract, so all three surfaces agree.
 */
export const listQuery = z
  .strictObject({
    month: monthInput.optional(),
    kind: transactionKindSchema.optional(),
    reportingClassification: reportingFilterSchema.optional(),
    paymentMethod: z.enum(['cash_bank', 'card', 'unknown']).optional(),
    cardId: z.uuid().optional(),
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

/**
 * Trash page: newest deletion first, same cursor mechanics and the SAME
 * filters as the live list (ADR-0018 readers agree), so a filtered view
 * keeps its shape when one of its rows is trashed or restored.
 */
export const trashQuery = listQuery
export type TrashQuery = z.input<typeof trashQuery>

export const spendingSummary = z.object({
  today: z.int(),
  lastSevenDays: z.int(),
  currency: z.literal('INR'),
})

/**
 * Add-transaction input (AC3.1, ADR-0018). `amount` is the RAW user string.
 *
 * ONE strict object, not a union: a union's errors nest under `errors` and
 * never flatten to fields, which would leave the add form without inline
 * messages. The cross-field rules (the payment matrix) live in the single
 * `superRefine` through `paymentIssues`, so each problem is attached to the
 * field that caused it with a user-readable message.
 *
 * Parsed output defaults `paymentMethod` to 'cash_bank' and `isRefund` to
 * false, so an existing income/expense request that sends no payment fields
 * behaves exactly as before: a Cash & Bank entry. The shape:
 *
 * - `income` / `expense`: `categoryId` required; Cash & Bank by default, or
 *   for an expense `paymentMethod: 'card'` + `cardId` (then `isRefund` may
 *   be true). A `cardId` without the Card method is an issue on
 *   `paymentMethod`.
 * - `transfer` (a card repayment): `cardId` required, NO `categoryId` (an
 *   issue on `categoryId` if sent), paid from Cash & Bank, never a refund.
 */
export const createPaymentTransactionInput = z
  .strictObject({
    kind: transactionKindSchema,
    amount: createTransactionInput.shape.amount,
    date: createTransactionInput.shape.date,
    categoryId: z.uuid().optional(),
    paymentMethod: paymentMethod.optional(),
    cardId: z.uuid().optional(),
    isRefund: z.boolean().default(false),
    notes: createTransactionInput.shape.notes,
    tags: createTransactionInput.shape.tags,
  })
  .superRefine((data, ctx) => {
    for (const { field, message } of paymentIssues({
      kind: data.kind,
      categoryId: data.categoryId,
      paymentMethod:
        data.paymentMethod ?? (data.kind === 'transfer' ? null : 'cash_bank'),
      cardId: data.cardId,
      isRefund: data.isRefund,
    })) {
      ctx.addIssue({ code: 'custom', path: [field], message })
    }
  })
  .transform((data) => ({
    ...data,
    paymentMethod: data.paymentMethod ?? 'cash_bank',
  }))
export type CreatePaymentTransactionInput = z.output<
  typeof createPaymentTransactionInput
>
