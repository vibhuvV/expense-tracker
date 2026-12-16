/**
 * MCP tool contracts (docs/MCP_IMPLEMENTATION_PLAN.md step 1) — client-safe
 * Zod, same style as the transactions schema: strictObject inputs, DTOs read
 * with z.infer, types never hand-written.
 *
 * Two rules matter here:
 * - Money: `amount` is the RAW INR decimal string and passes UNCHANGED to the
 *   transaction service. The transactions feature owns parseAmount
 *   (ADR-0005, one-authoritative-parse); this schema only checks the wire
 *   shape so garbage never reaches the service, and lets downstream errors
 *   own the range check.
 * - Identity: the caller never names a user. There is deliberately no user
 *   id field — the scope comes from the verified access token's subject
 *   server-side, and strictObject rejects every unknown key.
 */
import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'

export const mcpKindSchema = z.enum(['expense', 'income'])
export type McpKind = z.infer<typeof mcpKindSchema>

/**
 * A positive INR decimal string ('450.50'). Whole rupees may omit the
 * fraction; at most two decimals (paise). Zero in any spelling is rejected
 * here — the string is compared, never parsed, so no float math happens
 * (ADR-0005). The original string is forwarded unchanged.
 */
export const mcpAmountInput = z
  .string()
  .max(15, 'The amount string is too long.')
  .regex(/^\d{1,13}(\.\d{1,2})?$/, 'Use a plain INR amount like 450.50.')
  .superRefine((value, ctx) => {
    const [whole, fraction = ''] = value.split('.')
    if (/^0+$/.test(whole ?? '') && /^0*$/.test(fraction)) {
      ctx.addIssue({
        code: 'custom',
        message: 'The amount must be above zero.',
      })
    }
  })

/**
 * A real calendar day (2026-02-30 rejected via isIsoDate) or one of the two
 * relative words the engine resolves against the user's timezone (BE-2 uses
 * todayIn/addDays — dates.ts, never JS Date). Defaults to 'today'.
 */
export const mcpDateInput = z
  .union([
    z.string().refine(isIsoDate, 'Use a real date in YYYY-MM-DD format.'),
    z.literal('today'),
    z.literal('yesterday'),
  ])
  .default('today')

/** Add-transaction tool input — the ONLY tool this release exposes. */
export const addTransactionInput = z.strictObject({
  kind: mcpKindSchema,
  /** RAW INR decimal string; forwarded unchanged to the transaction service. */
  amount: mcpAmountInput,
  /** Category NAME (not id) — resolved against the caller's own categories. */
  category: z.string().trim().min(1, 'Name a category.').max(80),
  date: mcpDateInput,
  notes: z.string().trim().max(500, 'Use 500 characters or fewer.').optional(),
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'Tags cannot be empty.')
        .max(30, 'Use 30 characters or fewer per tag.'),
    )
    .max(10, 'Use at most 10 tags.')
    .optional(),
  /**
   * Idempotency key, one UUID per INTENDED entry: reused on retries, fresh
   * for a second purchase. BE-2 enforces the replay semantics.
   */
  requestId: z.uuid(),
})
export type AddTransactionInput = z.infer<typeof addTransactionInput>

/** One receipt: what was (or would have been) saved. */
export const mcpReceiptDto = z.object({
  /** The saved transaction id (a create revision carries it too). */
  savedId: z.string(),
  kind: mcpKindSchema,
  /** Integer paise (ADR-0005) — a safe integer on the wire, never a float. */
  amountMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  /** formatMoney output for the receipt text. */
  amountDisplay: z.string(),
  currency: z.literal('INR'),
  categoryId: z.string(),
  /** The matched category name as stored. */
  category: z.string(),
  /** The resolved calendar day, ISO YYYY-MM-DD. */
  date: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  /** The same day rendered in the user's date format. */
  dateDisplay: z.string(),
  /**
   * True when the call replayed an earlier requestId and the ORIGINAL result
   * is being returned again — nothing new was written this time. BE-2 fills
   * the semantics; the shape is part of this contract so the tool result
   * never changes under existing clients.
   */
  duplicated: z.boolean(),
})
export type McpReceipt = z.infer<typeof mcpReceiptDto>
