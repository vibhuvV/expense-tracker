import type { z } from 'zod'

import type {
  createPaymentTransactionInput,
  TransactionDto,
  TransactionKind,
  updateTransactionInput,
} from '../schema'

/**
 * Quick-add recency heuristic (AC4.2): the five most recently used category
 * IDs for one kind, newest use first — derived from a newest-first
 * transaction slice (see collectRecentTransactions for how the page builds
 * it from the query cache). The dialog keeps only those that still exist in
 * the user's active categories (a since-renamed or since-archived category
 * drops out). Repayments carry no category, so they never feed this.
 */
export function recentCategoryIds(
  recent: readonly TransactionDto[],
  kind: TransactionKind,
  limit = 5,
): string[] {
  const seen = new Set<string>()
  for (const transaction of recent) {
    if (transaction.kind !== kind || !transaction.category) continue
    seen.add(transaction.category.id)
    if (seen.size === limit) break
  }
  return [...seen]
}

/**
 * Dialog draft helpers. The dialog edits RAW user text (the amount stays a
 * string end to end); only the server's Zod schema turns it into paise, so
 * the wire never carries a double-parsed value (the amount transform in the
 * schema is not round-trip safe — a parsed number would fail it again).
 */

/** The select's values for a row with no card: Cash & Bank, or a legacy expense whose method is unknown. */
export const CASH_BANK = 'cash_bank'
export const UNASSIGNED = 'unknown'

/**
 * True when the payment-method select holds a card: anything that is
 * neither the Cash & Bank built-in nor the "Unassigned" placeholder.
 */
export function isCardId(method: string): boolean {
  return method !== '' && method !== CASH_BANK && method !== UNASSIGNED
}

/** The dialog's draft: raw text end to end, plus the selected card (or a built-in marker). */
export type TransactionDraft = {
  kind: TransactionKind
  amount: string
  date: string
  categoryId: string
  /** A card id, CASH_BANK, UNASSIGNED, or '' until a repayment picks a card. */
  method: string
  notes: string
  tags: string[]
}

/** What create sends: the raw draft shaped for the contract's input, amount un-parsed. */
export type CreateTransactionPayload = z.input<
  typeof createPaymentTransactionInput
>

/** The edit contract's own input (every field optional; kind is immutable). */
export type UpdateTransactionInput = z.input<typeof updateTransactionInput>

/** What edit sends: only the changed fields. */
export type UpdateTransactionChanges = Omit<UpdateTransactionInput, 'id'>

/**
 * The form values: the draft WITHOUT kind — the kind lives in dialog state
 * because it decides which fields are visible (and is immutable when editing).
 */
export type TransactionFormValues = Omit<TransactionDraft, 'kind'>

/**
 * Integer minor units → plain editable text for the amount input
 * ('125050' → '1250.50', '125000' → '1250'). Integer math and string
 * padding only — never a float, never toFixed.
 */
export function amountInputValue(amountMinor: number): string {
  const rupees = Math.trunc(amountMinor / 100)
  const paise = String(amountMinor % 100).padStart(2, '0')
  return paise === '00' ? String(rupees) : `${rupees}.${paise}`
}

/** The payment-method select's value for a saved row. */
function methodFor(transaction: TransactionDto): string {
  const cardId = transaction.cardId ?? null
  if (cardId !== null) return cardId
  // Only a legacy expense has no method; it keeps its "Unassigned" option.
  return (transaction.paymentMethod ?? null) === null ? UNASSIGNED : CASH_BANK
}

/** The values the form opens with (a blank create or the saved edit target). */
export function formValuesFor(
  transaction: TransactionDto | undefined,
  today: string,
): TransactionFormValues {
  if (!transaction) {
    return {
      amount: '',
      date: today,
      categoryId: '',
      method: CASH_BANK,
      notes: '',
      tags: [],
    }
  }
  return {
    amount: amountInputValue(transaction.amountMinor),
    date: transaction.date,
    categoryId: transaction.categoryId ?? '',
    method: methodFor(transaction),
    notes: transaction.notes ?? '',
    tags: transaction.tags,
  }
}

/** Splits composer text into trimmed, non-empty tag candidates. */
export function parseTagText(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '')
}

/**
 * Case-insensitive set equality, mirroring the service's no-op detection:
 * an edit that only respells 'Food' as 'food' writes nothing.
 */
export function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return (
    a.length === b.length &&
    a.every((tag) =>
      b.some((other) => other.toLowerCase() === tag.toLowerCase()),
    )
  )
}

/**
 * The payment fields an edit sends when the selection really changed —
 * always as one consistent triple, because the service re-checks the
 * combination (a card needs method 'card'; Cash & Bank needs no card).
 * Returns undefined when nothing about the payment changed, so an unassigned
 * legacy expense edited for another reason keeps its unknown method.
 */
export function paymentChanges({
  originalMethod,
  method,
  refund,
  wasRefund,
}: {
  /** The select's value when the dialog opened. */
  originalMethod: string
  method: string
  refund: boolean
  wasRefund: boolean
}): UpdateTransactionChanges | undefined {
  if (method === originalMethod && refund === wasRefund) return undefined
  // A refund flag only exists on a card purchase.
  const isRefund = isCardId(method) && refund
  if (method === originalMethod) return { isRefund }
  const cardId = isCardId(method) ? method : null
  return {
    paymentMethod: cardId === null ? 'cash_bank' : 'card',
    cardId,
    isRefund,
  }
}
