import { parseAmount } from '../../../lib/money'
import type { z } from 'zod'

import type {
  createRuleInput,
  updateRuleInput,
  RecurringRuleDto,
  RecurringRuleFrequency,
  RecurringRuleKind,
  RuleDraft,
} from '../schema'

/**
 * What the server functions actually accept: the contracts' INPUT shapes
 * (before the notes transform), which is what crosses the RPC wire —
 * notes travels as '' to clear, never as null.
 */
export type CreateRulePayload = z.input<typeof createRuleInput>
export type UpdateRulePayload = z.input<typeof updateRuleInput>

/** Human labels for the frequency tuple in ./contracts (AC5.8). */
export const FREQUENCY_LABELS: Record<RecurringRuleFrequency, string> = {
  weekly: 'Weekly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
}

/** Human labels for the status tuple in ./contracts (AC5.5). */
export const STATUS_LABELS: Record<RecurringRuleDto['status'], string> = {
  active: 'Active',
  paused: 'Paused',
  cancelled: 'Cancelled',
}

/**
 * Rule-dialog draft helpers, mirroring the transactions feature's
 * client/draft.ts: the dialog edits RAW user text (the amount stays a
 * string end to end); parseAmount runs exactly once at submit and the
 * server re-checks the invariants on the integer paise it receives.
 */

/** The dialog's form values (kind lives in dialog state — it decides which
 * categories load, and is immutable when editing, like transactions). */
export type RuleFormValues = {
  title: string
  amount: string
  categoryId: string
  cardId: string
  frequency: RecurringRuleFrequency
  startDate: string
  /** '' = no end date (the inclusive last due date, AC5.5). */
  endDate: string
  notes: string
}

/**
 * Integer minor units → plain editable text ('125050' → '1250.50').
 * Integer math and string padding only — never a float, never toFixed.
 */
export function amountInputValue(amountMinor: number): string {
  const rupees = Math.trunc(amountMinor / 100)
  const paise = String(amountMinor % 100).padStart(2, '0')
  return paise === '00' ? String(rupees) : `${rupees}.${paise}`
}

/**
 * The values the create form opens with. The start date defaults to the
 * SERVER-provided today (the route loader's value — never computed here,
 * ADR-0006); a "Make recurring" draft prefills the rest of the fields.
 */
export function createDraftValues(
  draft: RuleDraft | undefined,
  today: string,
): RuleFormValues {
  if (!draft) {
    return {
      title: '',
      amount: '',
      categoryId: '',
      cardId: '',
      frequency: 'monthly',
      startDate: today,
      endDate: '',
      notes: '',
    }
  }
  return {
    title: draft.title,
    amount: amountInputValue(draft.amountMinor),
    categoryId: draft.categoryId,
    cardId: draft.cardId ?? '',
    frequency: 'monthly',
    startDate: today,
    endDate: '',
    notes: '',
  }
}

/** The values the edit form opens with. */
export function editDraftValues(rule: RecurringRuleDto): RuleFormValues {
  return {
    title: rule.title,
    amount: amountInputValue(rule.amountMinor),
    categoryId: rule.categoryId,
    cardId: rule.cardId ?? '',
    frequency: rule.frequency,
    startDate: rule.startDate,
    endDate: rule.endDate ?? '',
    notes: rule.notes ?? '',
  }
}

/** What create sends: the parsed amount as integer paise (ADR-0005). */
export function buildCreatePayload(
  values: RuleFormValues,
  kind: RecurringRuleKind,
): CreateRulePayload {
  const payload: CreateRulePayload = {
    kind,
    title: values.title,
    amountMinor: parseAmount(values.amount),
    currency: 'INR',
    categoryId: values.categoryId,
    frequency: values.frequency,
    startDate: values.startDate,
  }
  if (kind === 'expense' && values.cardId) payload.cardId = values.cardId
  if (values.endDate !== '') payload.endDate = values.endDate
  if (values.notes.trim() !== '') payload.notes = values.notes
  return payload
}

/**
 * What edit sends (AC5.6): only the CHANGED fields, in the shape
 * updateRuleInput expects; `endDate: null` clears the end date and a blank
 * note clears the note. Returns null when nothing changed — a no-op save
 * just closes the dialog.
 */
export function buildUpdatePayload(
  rule: RecurringRuleDto,
  values: RuleFormValues,
): UpdateRulePayload | null {
  const changes: UpdateRulePayload = { id: rule.id }
  if (values.title !== rule.title) changes.title = values.title
  const amountMinor = parseAmount(values.amount)
  if (amountMinor !== rule.amountMinor) changes.amountMinor = amountMinor
  if (values.categoryId !== rule.categoryId)
    changes.categoryId = values.categoryId
  if (values.frequency !== rule.frequency) changes.frequency = values.frequency
  if (values.startDate !== rule.startDate) changes.startDate = values.startDate
  if (values.endDate !== (rule.endDate ?? '')) {
    changes.endDate = values.endDate === '' ? null : values.endDate
  }
  if (values.notes.trim() !== (rule.notes ?? '')) {
    changes.notes = values.notes
  }
  if (values.cardId !== (rule.cardId ?? ''))
    changes.cardId = values.cardId || null
  const touched =
    changes.title !== undefined ||
    changes.notes !== undefined ||
    changes.amountMinor !== undefined ||
    changes.categoryId !== undefined ||
    changes.cardId !== undefined ||
    changes.frequency !== undefined ||
    changes.startDate !== undefined ||
    changes.endDate !== undefined
  return touched ? changes : null
}
