/**
 * Recurring Zod contracts (ADR-0009 appendix, ADR-0010) — client-safe: the
 * boundary's single source of truth for rule data crossing between the
 * browser and server/functions.ts. Types come from `z.infer` only.
 *
 * Unlike transactions (where the raw amount string is parsed ONCE here), a
 * rule's amount already crosses the wire as integer paise (`amountMinor`,
 * ADR-0005), so this file has no money transform and services re-check the
 * > 0 invariant directly. Dates are real calendar days via isIsoDate
 * (ADR-0006). The enums derive from ./contracts (architect finding 4).
 */
import { z } from 'zod'

import { isIsoDate } from '../../lib/dates'
import { MAX_AMOUNT_MINOR } from '../../lib/money'
import {
  RECURRING_FREQUENCIES,
  RECURRING_KINDS,
  RECURRING_STATUSES,
} from './contracts'

export const recurringKindSchema = z.enum(RECURRING_KINDS)
export type RecurringRuleKind = z.infer<typeof recurringKindSchema>

export const recurringFrequencySchema = z.enum(RECURRING_FREQUENCIES)
export type RecurringRuleFrequency = z.infer<typeof recurringFrequencySchema>

export const recurringStatusSchema = z.enum(RECURRING_STATUSES)
export type RecurringRuleStatus = z.infer<typeof recurringStatusSchema>

const noNullByte = /^[^\0]*$/u
const title = z
  .string()
  .trim()
  .min(1, 'Enter a title.')
  .max(120, 'Use 120 characters or fewer.')
  .regex(noNullByte, 'Enter a valid title.')

const notes = z
  .string()
  .trim()
  .max(500, 'Use 500 characters or fewer.')
  .regex(noNullByte, 'Enter a valid note.')
  // An empty note stores as NULL (same column shape as "never had one").
  .transform((value) => (value === '' ? null : value))

/** Integer paise (ADR-0005): a safe positive integer, never a float. */
const amountMinor = z
  .number('Enter a valid amount.')
  .int('Enter a valid amount.')
  .refine(Number.isSafeInteger, 'That amount is too large.')
  .positive('Enter an amount greater than zero.')
  .refine((value) => value <= MAX_AMOUNT_MINOR, 'That amount is too large.')

const currencyCode = z
  .string()
  .trim()
  .length(3, 'Use a 3-letter currency code.')
  .transform((value) => value.toUpperCase())

/** A real calendar day (2026-02-30 is rejected), kept as the ISO string. */
const dateInput = z
  .string()
  .refine(isIsoDate, 'Enter a real date in YYYY-MM-DD format.')

const monthInput = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Use the YYYY-MM month format.')

/**
 * Create-rule input (AC5.1). `startDate` is optional and defaults to TODAY
 * IN THE USER'S ZONE — a Zod default cannot know the zone, so the service
 * fills it (and never backfills before it: AC5.7). `endDate` is the
 * INCLUSIVE last due date (AC5.5). Amounts are integer paise; the only
 * currency in iteration 1 is INR (the default exists so later phases can
 * pass another code explicitly).
 */
export const createRuleInput = z
  .strictObject({
    kind: recurringKindSchema,
    title,
    notes: notes.optional(),
    amountMinor,
    currency: currencyCode.default('INR'),
    categoryId: z.uuid(),
    cardId: z.uuid().optional(),
    frequency: recurringFrequencySchema,
    startDate: dateInput.optional(),
    endDate: dateInput.optional(),
  })
  .superRefine((data, ctx) => {
    // Attach the cross-field issue to the END DATE field so the form can
    // show it inline (fieldErrors.endDate), not as a form-level error.
    if (
      data.endDate !== undefined &&
      data.startDate !== undefined &&
      data.endDate < data.startDate
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'The end date must be on or after the start date.',
      })
    }
  })
export type CreateRuleInput = z.infer<typeof createRuleInput>

/**
 * Edit input (AC5.6): every field optional, only CHANGED fields submitted.
 * Kind is immutable (it would break the category-kind invariant) and status
 * changes go through pause/resume/cancel. `endDate: null` clears the end
 * date. A schedule edit (frequency or startDate) also moves
 * generate_from_date forward — the service enforces that (Architecture §6).
 */
export const updateRuleInput = z
  .strictObject({
    id: z.uuid(),
    title: title.optional(),
    notes: notes.optional(),
    amountMinor: amountMinor.optional(),
    currency: currencyCode.optional(),
    categoryId: z.uuid().optional(),
    cardId: z.uuid().nullable().optional(),
    frequency: recurringFrequencySchema.optional(),
    startDate: dateInput.optional(),
    endDate: dateInput.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const touched =
      data.title !== undefined ||
      data.notes !== undefined ||
      data.amountMinor !== undefined ||
      data.currency !== undefined ||
      data.categoryId !== undefined ||
      data.cardId !== undefined ||
      data.frequency !== undefined ||
      data.startDate !== undefined ||
      data.endDate !== undefined
    if (!touched) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide at least one change to make.',
      })
      return
    }
    // Only-endDate submissions are checked against the stored start date in
    // the service; when both arrive, attach the issue to the end date field.
    if (
      data.endDate !== undefined &&
      data.endDate !== null &&
      data.startDate !== undefined &&
      data.endDate < data.startDate
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'The end date must be on or after the start date.',
      })
    }
  })
export type UpdateRuleInput = z.infer<typeof updateRuleInput>

/** Target for pause, resume, cancel, delete and getRule. */
export const ruleIdInput = z.strictObject({ id: z.uuid() })
export type RuleIdInput = z.infer<typeof ruleIdInput>

/** "Make recurring" source transaction (AC5.9). */
export const draftFromTransactionInput = z.strictObject({
  transactionId: z.uuid(),
})
export type DraftFromTransactionInput = z.infer<
  typeof draftFromTransactionInput
>

/** List filters (AC5.8): by status; soft-deleted rules never appear. */
export const ruleFilters = z.strictObject({
  status: recurringStatusSchema.optional(),
  investmentsOnly: z.boolean().optional(),
})
export type RuleFilters = z.infer<typeof ruleFilters>

const safeAmount = z
  .number()
  .int()
  .refine(Number.isSafeInteger, 'Amount is not a safe integer.')

/**
 * Every value a revision diff may carry (ADR-0015) — the same shape the
 * transactions feature uses for its diffs; declared locally so the features'
 * client-safe contracts stay decoupled.
 */
export type RevisionValue = string | number | boolean | null | string[]

const isoDate = z.string().refine(isIsoDate, 'Date must be an ISO YYYY-MM-DD.')

/** A rule as the client sees it (row projection + engine projections). */
export const recurringRuleDto = z.object({
  isInvestment: z.boolean(),
  id: z.string(),
  kind: recurringKindSchema,
  title: z.string(),
  notes: z.string().nullable(),
  amountMinor: safeAmount,
  currency: z.string().length(3),
  categoryId: z.string(),
  categoryName: z.string(),
  cardId: z.string().nullable().optional(),
  frequency: recurringFrequencySchema,
  startDate: isoDate,
  /** INCLUSIVE last due date, or null for "no end" (AC5.5). */
  endDate: isoDate.nullable(),
  status: recurringStatusSchema,
  pausedOn: isoDate.nullable(),
  cancelledOn: isoDate.nullable(),
  /** Next due date from today; null for paused/cancelled/past-end rules. */
  nextDueDate: isoDate.nullable(),
  /** amountMinor × occurrences in [today, today+1 year) (AC5.8). */
  yearlyCostMinor: safeAmount,
  /** Ledger rows generated so far (how many times it has posted). */
  occurrenceCount: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type RecurringRuleDto = z.infer<typeof recurringRuleDto>

/** The rules list: capped (RULES_LIST_CAP) with the unfiltered total. */
export const recurringRulePageDto = z.object({
  items: z.array(recurringRuleDto),
  total: z.number().int(),
})
export type RecurringRulePage = z.infer<typeof recurringRulePageDto>

/**
 * AC5.9 prefill for the create-rule form. Draft only — the UI still
 * submits createRule. `title` pre-fills from the transaction's notes
 * (truncated to the 120-char rule cap); `isRecurring` lets the UI warn
 * when the transaction was itself generated by a rule.
 */
export const ruleDraftDto = z.object({
  transactionId: z.string(),
  cardId: z.string().nullable().optional(),
  kind: recurringKindSchema,
  amountMinor: safeAmount,
  currency: z.string().length(3),
  categoryId: z.string(),
  title: z.string(),
  date: isoDate,
  isRecurring: z.boolean(),
})
export type RuleDraft = z.infer<typeof ruleDraftDto>

/** One projected bill in the next-30-days list (AC6.1). */
export const upcomingBillDto = z.object({
  isInvestment: z.boolean(),
  ruleId: z.string(),
  title: z.string(),
  kind: recurringKindSchema,
  amountMinor: safeAmount,
  currency: z.string().length(3),
  categoryName: z.string(),
  categoryColor: z.string(),
  categoryIcon: z.string(),
  dueDate: isoDate,
  daysUntil: z.number().int().min(0),
  /** AC6.2: the bill posts on today's page load. */
  postsToday: z.boolean(),
})
export type UpcomingBill = z.infer<typeof upcomingBillDto>

/**
 * One per-currency total. Amounts are NEVER summed across currencies
 * (ADR-0005) — iteration 1 only ever has INR, but the shape is ready.
 */
export const currencyTotalDto = z.object({
  currency: z.string().length(3),
  amountMinor: safeAmount,
})
export type CurrencyTotal = z.infer<typeof currencyTotalDto>

/** One occurrence inside the month grid. */
export const monthOccurrenceDto = z.object({
  isInvestment: z.boolean(),
  ruleId: z.string(),
  title: z.string(),
  kind: recurringKindSchema,
  amountMinor: safeAmount,
  currency: z.string().length(3),
})
export type MonthOccurrence = z.infer<typeof monthOccurrenceDto>

/** One day of the month grid (days without occurrences are omitted). */
export const monthDayDto = z.object({
  date: isoDate,
  occurrences: z.array(monthOccurrenceDto),
  totals: z.array(currencyTotalDto),
})
export type MonthDay = z.infer<typeof monthDayDto>

/**
 * Upcoming projection input (task 4.5). `today` is injected SERVER-SIDE in
 * the user's zone (ADR-0006) — the browser never derives a calendar day;
 * `month` defaults to today's month when omitted.
 */
export const upcomingQuery = z.strictObject({
  today: dateInput,
  month: monthInput.optional(),
})
export type UpcomingQuery = z.infer<typeof upcomingQuery>

/** What the CLIENT may send: only the month; "today" stays server-side. */
export const upcomingFilters = z.strictObject({
  month: monthInput.optional(),
})
export type UpcomingFilters = z.infer<typeof upcomingFilters>

/** The full projection: next-30-days list plus the month grid (AC6.1–6.3). */
export const upcomingBillsDto = z.object({
  today: isoDate,
  month: monthInput,
  items: z.array(upcomingBillDto),
  /** AC6.3 period total over the 30-day list, grouped per currency. */
  next30DaysTotals: z.array(currencyTotalDto),
  monthGrid: z.object({
    month: monthInput,
    days: z.array(monthDayDto),
    totals: z.array(currencyTotalDto),
  }),
})
export type UpcomingBills = z.infer<typeof upcomingBillsDto>

/* --------------------------------------------------------------------- *
 * Calendar read model (owner-directed calendar redesign, Architecture
 * §8): per-day income/expense totals for a month and the full entry list
 * for one day. Real transactions ALWAYS count (past and future-dated);
 * recurring projections follow the ledger-truth rule (ADR-0007):
 * - day > today  → project;
 * - day === today → project only while the ledger has no POSTED
 *   transaction for (rule, due_date);
 * - day < today → never project (a generated transaction whose row was
 *   later trashed stays "posted" — no projection is resurrected).
 * --------------------------------------------------------------------- */

/**
 * One day cell of the calendar month. ONLY days with at least one
 * transaction or projected occurrence appear (same omission rule as the
 * upcoming monthGrid) — the FE renders empty cells without data.
 */
export const calendarMonthDayDto = z.object({
  date: isoDate,
  income: z.array(currencyTotalDto),
  expense: z.array(currencyTotalDto),
  investment: z.array(currencyTotalDto).optional(),
})
export type CalendarMonthDay = z.infer<typeof calendarMonthDayDto>

export const calendarMonthDto = z.object({
  month: monthInput,
  days: z.array(calendarMonthDayDto),
})
export type CalendarMonth = z.infer<typeof calendarMonthDto>

export const calendarEntrySourceSchema = z.enum(['transaction', 'projected'])
export type CalendarEntrySource = z.infer<typeof calendarEntrySourceSchema>

/** One entry in the day detail: a posted transaction or a projection. */
export const calendarEntryDto = z.object({
  isInvestment: z.boolean(),
  source: calendarEntrySourceSchema,
  kind: z.enum(['expense', 'income', 'transfer']),
  amountMinor: z.int(),
  currency: z.string().length(3),
  /** What the row is called: for a transaction, its notes falling back to
   * the category name (mirrors the transactions list); for a projection,
   * the RULE's title — the upcoming bill's name. */
  title: z.string(),
  categoryId: z.string().nullable(),
  categoryName: z.string(),
  categoryColor: z.string(),
  categoryIcon: z.string(),
  /** The recurring badge: rule id when recurring, else null. */
  recurringRuleId: z.string().nullable(),
  /** Set only for posted generated transactions; projections have none. */
  recurringOccurrenceId: z.string().nullable(),
  /** The transaction row id; projections have no row yet, so it is absent. */
  id: z.string().optional(),
})
export type CalendarEntry = z.infer<typeof calendarEntryDto>

export const calendarDayDto = z.object({
  date: isoDate,
  entries: z.array(calendarEntryDto),
})
export type CalendarDay = z.infer<typeof calendarDayDto>

/** Service input: the read model needs the caller's server-derived today. */
export const calendarMonthQuery = z.strictObject({
  month: monthInput,
  today: dateInput,
})
export type CalendarMonthQuery = z.infer<typeof calendarMonthQuery>

export const calendarDayQuery = z.strictObject({
  date: dateInput,
  today: dateInput,
})
export type CalendarDayQuery = z.infer<typeof calendarDayQuery>

/** What the CLIENT may send: month/date only; "today" stays server-side. */
export const calendarMonthFilters = z.strictObject({
  month: monthInput.optional(),
})
export type CalendarMonthFilters = z.infer<typeof calendarMonthFilters>

export const calendarDayFilters = z.strictObject({
  date: dateInput,
})
export type CalendarDayFilters = z.infer<typeof calendarDayFilters>
