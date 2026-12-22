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

import { budgetPeriodKindSchema } from '../budgets/contracts'
import { budgetCoverageDto, budgetStatusSchema } from '../budgets/schema'
import { savingsRateDto } from '../insights/schema'
import {
  listQuery,
  reportingClassificationSchema,
  transactionKindSchema,
} from '../transactions/schema'
import { listPaymentCardsInput, paymentCardDto } from '../payment-cards/schema'
import { repairItem } from '../transactions/repair-schema'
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

/** Input for one transaction in either write tool. */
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

export const listPaymentAccountsInput = listPaymentCardsInput.pick({
  includeArchived: true,
  cursor: true,
})

export const paymentAccountCardDto = paymentCardDto.pick({
  id: true,
  name: true,
  issuer: true,
  lastFour: true,
  currency: true,
  revision: true,
  archivedAt: true,
  outstandingMinor: true,
})

export const paymentAssignmentInput = z
  .strictObject({
    transactionId: z.uuid(),
    expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
    paymentMethod: z.enum(['cash_bank', 'card']),
    cardId: z.uuid().optional(),
    isRefund: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.paymentMethod === 'card') !== (value.cardId !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['cardId'],
        message: 'Provide a card ID only for a card payment.',
      })
    }
    if (value.paymentMethod === 'cash_bank' && value.isRefund) {
      ctx.addIssue({
        code: 'custom',
        path: ['isRefund'],
        message: 'Only card expenses can be marked as refunds.',
      })
    }
  })

export const updateTransactionPaymentInput = paymentAssignmentInput.safeExtend({
  confirmed: z.literal(true),
  requestId: z.uuid(),
})

export const mcpPaymentUpdateReceipt = z.object({
  id: z.string(),
  paymentMethod: z.enum(['cash_bank', 'card']),
  cardId: z.string().nullable(),
  isRefund: z.boolean(),
  updatedAt: z.iso.datetime(),
  duplicated: z.boolean(),
})

export const previewPaymentRepairInput = repairItem.extend({
  action: z.enum(['apply', 'undo']),
})

export const applyPaymentRepairInput = previewPaymentRepairInput.extend({
  requestId: z.uuid(),
  confirmed: z.literal(true),
  reviewDigest: z.string().regex(/^[0-9a-f]{64}$/),
})

export const mcpPaymentRepairReceipt = z.object({
  transactionId: z.string(),
  cardId: z.string(),
  revisionId: z.string(),
  action: z.enum(['apply', 'undo']),
  duplicated: z.boolean(),
})

export const MAX_MCP_BATCH_SIZE = 25

export const updateTransactionPaymentsBulkInput = z.strictObject({
  confirmed: z.literal(true),
  requestId: z.uuid(),
  updates: z
    .array(paymentAssignmentInput)
    .min(1)
    .max(MAX_MCP_BATCH_SIZE)
    .refine(
      (updates) =>
        new Set(updates.map(({ transactionId }) => transactionId.toLowerCase()))
          .size === updates.length,
      'Use a distinct transaction ID for each change.',
    ),
})

export const mcpBulkPaymentUpdateReceipt = z.object({
  updates: z.array(mcpPaymentUpdateReceipt.omit({ duplicated: true })),
  duplicated: z.boolean(),
})

export const addTransactionsBulkInput = z.strictObject({
  transactions: z
    .array(addTransactionInput)
    .min(1)
    .max(MAX_MCP_BATCH_SIZE)
    .refine(
      (entries) =>
        new Set(entries.map((entry) => entry.requestId.toLowerCase())).size ===
        entries.length,
      'Use a distinct requestId for each transaction in the batch.',
    ),
})

/** One receipt: what was (or would have been) saved. */
export const mcpReceiptDto = z.object({
  /** The saved transaction id (a create revision carries it too). */
  savedId: z.string(),
  reportingClassification: reportingClassificationSchema,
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

/* --------------------------------------------------------------------- *
 * Read tools (plan step 3, amended) — strict inputs, receipt-style output
 * --------------------------------------------------------------------- */

const monthWire = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Use the YYYY-MM month format.')

/** A filter amount bound: the SAME wire shape as the write tool's amount
 * (raw INR decimal string, zero rejected) so reads and writes cannot drift. */
const amountBound = mcpAmountInput

/**
 * get_transactions input. Time is `from`/`to` (inclusive ISO days) — no
 * month on this tool. `category` is a NAME resolved with the active-exact
 * matching rule; `limit` defaults to 10 and caps at 25; `cursor` is the
 * opaque token the previous page returned (the LIST service's cursor, so
 * paging semantics can never drift from the Transactions page).
 */
export const getTransactionsInput = z.strictObject({
  kind: transactionKindSchema.optional(),
  reportingClassification: listQuery.shape.reportingClassification,
  paymentMethod: listQuery.shape.paymentMethod,
  from: z
    .string()
    .refine(isIsoDate, 'Use a real date in YYYY-MM-DD format.')
    .optional(),
  to: z
    .string()
    .refine(isIsoDate, 'Use a real date in YYYY-MM-DD format.')
    .optional(),
  /** Category NAME — resolved against the caller's own ACTIVE categories. */
  category: z.string().trim().min(1, 'Name a category.').max(80).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  amountMin: amountBound.optional(),
  amountMax: amountBound.optional(),
  limit: z.number().int().min(1).max(25).default(10),
  cursor: z.string().min(1).optional(),
})
export type GetTransactionsInput = z.infer<typeof getTransactionsInput>

/** One listed transaction, receipt-style (labelled, display-ready). */
export const mcpTransactionEntryDto = z.object({
  id: z.string(),
  date: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  dateDisplay: z.string(),
  kind: transactionKindSchema,
  reportingClassification: reportingClassificationSchema,
  paymentMethod: z.enum(['cash_bank', 'card']).nullable(),
  updatedAt: z.iso.datetime(),
  cardId: z.string().nullable().optional(),
  isRefund: z.boolean().optional(),
  amountMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  /**
   * FIN-01: the row's signed effect on consumption — negative for a refund,
   * otherwise the stored amount. Summing this over `spending` rows
   * reconciles a paginated list against the dashboard without knowing the
   * refund rule. `amountMinor` and `isRefund` stay for older callers.
   */
  signedAmountMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  amountDisplay: z.string(),
  currency: z.string().length(3),
  /** The category's stored name (the snapshot the app itself renders). */
  category: z.string().nullable(),
  tags: z.array(z.string()),
  notes: z.string().nullable(),
})
export type McpTransactionEntry = z.infer<typeof mcpTransactionEntryDto>

export const mcpTransactionsPageDto = z.object({
  items: z.array(mcpTransactionEntryDto),
  /** Opaque cursor for the next page, or null when this was the last one. */
  nextCursor: z.string().nullable(),
})
export type McpTransactionsPage = z.infer<typeof mcpTransactionsPageDto>

/** get_dashboard_summary input: an optional YYYY-MM month, nothing else. */
export const dashboardSummaryInput = z.strictObject({
  /** Defaults to the current month in the user's timezone. */
  month: monthWire.optional(),
})
export type DashboardSummaryInput = z.infer<typeof dashboardSummaryInput>

/** One labelled per-currency total with its formatted display. */
export const mcpMoneyRowDto = z.object({
  currency: z.string().length(3),
  amountMinor: z
    .number()
    .int()
    .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
  amountDisplay: z.string(),
})
export type McpMoneyRow = z.infer<typeof mcpMoneyRowDto>

/**
 * The dashboard's aggregates, text-alternative shaped: the same read models
 * the dashboard page renders — last-7-days spending, month income/expenses/
 * net (net = savings, computed by the insights read model itself), budget
 * statuses, goal progress and the health score (which always scores the
 * user's CURRENT month, exactly like the dashboard card).
 */
export const dashboardSummaryDto = z.object({
  month: monthWire,
  today: z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.'),
  timeZone: z.string().min(1),
  spending: z.object({
    today: mcpMoneyRowDto,
    lastSevenDays: mcpMoneyRowDto,
  }),
  income: z.array(mcpMoneyRowDto),
  expenses: z.array(mcpMoneyRowDto),
  investmentReporting: z.boolean(),
  investments: z.array(mcpMoneyRowDto),
  /**
   * FIN-01: savings minus contributions — income left after consumption and
   * this month's contributions, before goals and upcoming bills; never a
   * balance. Empty before investment reporting is opted in (the figure is
   * undefined while contributions still sit inside expenses).
   */
  incomeAfterSpendingAndInvestments: z.array(mcpMoneyRowDto),
  savingsRate: z.array(savingsRateDto),
  net: z.array(mcpMoneyRowDto),
  cashFlow: z.array(
    mcpMoneyRowDto.extend({
      complete: z.boolean(),
      unknownExpenseCount: z.number().int().nonnegative(),
    }),
  ),
  budgets: z.array(
    z.object({
      category: z.string(),
      /** The budgets feature's status — `at_limit` is exactly 100 % used. */
      status: budgetStatusSchema,
      currency: z.string().length(3),
      /**
       * BUD-01 (D7): the ALLOWANCE the status was computed against —
       * monthly → base, rollover → carry-in + base, annual → the limit —
       * so a reader that ignores the period fields below still compares
       * spend with the right number. `spentMinor` is the month's spend
       * (year to date for an annual budget).
       */
      budgetMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
      budgetDisplay: z.string(),
      spentMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
      spentDisplay: z.string(),
      remainingMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
      remainingDisplay: z.string(),
      /** FIN-02: final text from the server — why this status. */
      reason: z.string(),
      /** FIN-02: the category is a fixed commitment; paid exactly to its
       * limit it reads "Paid in full" and raises no insight card. */
      categoryIsFixed: z.boolean(),
      /**
       * BUD-01 period fields (plan §Readers, MCP row) — additive. Optional
       * IN THE TYPE only so pre-BUD-01 fixtures keep parsing (the same
       * transition as budgetProgressDto); the summary service ALWAYS puts
       * them on the wire, with the monthly constants 'monthly', base, 0 and
       * nulls for a row without a period fold.
       */
      periodKind: budgetPeriodKindSchema.optional(),
      /** The configured limit of the row governing the month. */
      baseMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.')
        .optional(),
      baseDisplay: z.string().optional(),
      /** Unused allowance brought into this month (0 monthly/annual). */
      carryInMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.')
        .optional(),
      carryInDisplay: z.string().optional(),
      /** What flows to the next month; null when the period carries nothing. */
      carryOutMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.')
        .nullable()
        .optional(),
      carryOutDisplay: z.string().nullable().optional(),
      /** Annual only: 1–12, the viewed month's number in its year. */
      annualMonthsElapsed: z
        .number()
        .int()
        .min(1)
        .max(12)
        .nullable()
        .optional(),
      /** Annual only: limit ÷ 12, rounded to the paisa. */
      monthlyFundingMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.')
        .nullable()
        .optional(),
      monthlyFundingDisplay: z.string().nullable().optional(),
      /**
       * The period-aware text line the summary renders: `reason` extended,
       * per period, with the facts only this row carries — a rollover month
       * states what carries forward, an annual one its months elapsed and
       * the about-X-a-month funding. For a monthly budget it is exactly
       * `reason` (the wording never changed). Always on the wire.
       */
      text: z.string().optional(),
    }),
  ),
  /**
   * FIN-02: per currency, how much of the month's spending sits in
   * budgeted categories — the budgets page's own coverage figure. A
   * currency is absent when its spending cannot be totalled safely;
   * `coveredPercent` is null when no meaningful share exists.
   */
  budgetCoverage: z.array(budgetCoverageDto),
  goals: z.array(
    z.object({
      name: z.string(),
      status: z.enum(['active', 'achieved', 'archived']),
      currency: z.string().length(3),
      targetMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
      targetDisplay: z.string(),
      savedMinor: z
        .number()
        .int()
        .refine(Number.isSafeInteger, 'Amount is not a safe integer.'),
      savedDisplay: z.string(),
      progressPercent: z.number().min(0).max(1),
    }),
  ),
  healthScore: z.object({
    total: z.number().min(0).max(100),
    components: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        status: z.enum(['ok', 'neutral', 'low']),
        points: z.number().min(0),
        maxPoints: z.number().int().positive(),
      }),
    ),
  }),
})
export type DashboardSummary = z.infer<typeof dashboardSummaryDto>

/** One linked client (Settings → Integrations status panel). */
export const mcpConsentDto = z.object({
  /** The consent row id — the Disconnect target (deleteOAuthConsent { id }). */
  id: z.string(),
  clientId: z.string(),
  clientName: z.string().nullable(),
  scopes: z.array(z.string()),
  /** ISO 8601 timestamp. */
  createdAt: z.iso.datetime(),
})
export type McpConsent = z.infer<typeof mcpConsentDto>

/** disconnectMcpClient input: the consent ROW id (never a client id — the
 * client to revoke is taken from the verified owned consent row). */
export const disconnectMcpInput = z.strictObject({ consentId: z.uuid() })
export type DisconnectMcpInput = z.infer<typeof disconnectMcpInput>

/** disconnectMcpClient result: what was revoked for that one client. */
export const disconnectResultDto = z.object({
  /** The client the consent belonged to (resolved server-side). */
  clientId: z.string(),
  revokedRefreshTokens: z.number().int().nonnegative(),
  revokedAccessTokens: z.number().int().nonnegative(),
})
export type DisconnectResult = z.infer<typeof disconnectResultDto>

/** getMcpIntegrationStatus output — the Settings panel's server side. */
export const integrationStatusDto = z.object({
  writesEnabled: z.boolean(),
  /** The canonical MCP endpoint URL to copy into the client. */
  endpointUrl: z.string(),
  timeZone: z.string().min(1),
  consents: z.array(mcpConsentDto),
})
export type IntegrationStatus = z.infer<typeof integrationStatusDto>
