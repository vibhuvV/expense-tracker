import type { TransactionDto, TransactionKind } from '../schema'

/**
 * Quick-add recency heuristic (AC4.2): the five most recently used category
 * IDs for one kind, newest use first — derived from a newest-first
 * transaction slice (see collectRecentTransactions for how the page builds
 * it from the query cache). The dialog keeps only those that still exist in
 * the user's active categories (a since-renamed or since-archived category
 * drops out).
 */
export function recentCategoryIds(
  recent: readonly TransactionDto[],
  kind: TransactionKind,
  limit = 5,
): string[] {
  const seen = new Set<string>()
  for (const transaction of recent) {
    if (transaction.kind !== kind || !transaction.category) continue
    seen.add(transaction.categoryId)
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

/** The dialog's draft: exactly the create input's shape, all fields present. */
export type TransactionDraft = {
  kind: TransactionKind
  amount: string
  date: string
  categoryId: string
  notes: string
  tags: string[]
}

/** What create sends: the raw draft, amount un-parsed. Notes optional ('' = none). */
export type CreateTransactionPayload = Omit<TransactionDraft, 'notes'> & {
  notes?: string
}

/** What edit sends: only the changed fields (kind is immutable). */
export type UpdateTransactionChanges = Partial<Omit<TransactionDraft, 'kind'>>

/**
 * The form values: the draft WITHOUT kind — the kind lives in dialog state
 * because it decides which categories load (and is immutable when editing).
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
      notes: '',
      tags: [],
    }
  }
  return {
    amount: amountInputValue(transaction.amountMinor),
    date: transaction.date,
    categoryId: transaction.categoryId,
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
