/**
 * The unified Trash's client-side model (AC14.1): the row shape the five
 * sources merge into, the per-type badge labels, and the disabled-action
 * reasons derived from each entry's canRestore/canPurge flags. Pure data
 * and string work — no React, no server imports — so tests and the page
 * share one source of truth.
 *
 * The four capped lists are structurally this entry shape; the literal
 * entity types mirror the services' entity constants (the services are
 * the source of truth — each feature's trash service emits exactly these).
 */
import type { TransactionDto } from '../schema'

export type TrashEntryType =
  'recurring_rule' | 'budget' | 'savings_goal' | 'net_worth_account'

/** One capped-list entry, as every non-transaction trash service emits it. */
export interface TrashEntry {
  entityType: TrashEntryType
  entityId: string
  label: string
  /** ISO 8601 instant of the removal (the merged list sorts on it). */
  deletedAt: string
  canRestore: boolean
  canPurge: boolean
}

/** One merged Trash row: a rich transaction, or a capped-list entry. */
export type TrashRow =
  | { source: 'transaction'; deletedAt: string; transaction: TransactionDto }
  | { source: 'entry'; deletedAt: string; entry: TrashEntry }

/** The badge text per entity type (transactions included). */
export const TRASH_TYPE_LABELS: Record<TrashEntryType | 'transaction', string> =
  {
    transaction: 'Transaction',
    recurring_rule: 'Rule',
    budget: 'Budget',
    savings_goal: 'Goal',
    net_worth_account: 'Account',
  }

/**
 * Why Restore is refused, per type — shown on the disabled button (and as
 * row subtext). The flags come from the services: budgets are unrestorable
 * while their category is archived; cancelled rules refuse; goals and
 * accounts always restore. Null = restorable.
 */
export function restoreBlockReason(entry: TrashEntry): string | null {
  switch (entry.entityType) {
    case 'budget':
      return 'Cannot restore yet — its category is archived. Restore the category first.'
    case 'recurring_rule':
      return 'Cancelled rules cannot be restored.'
    default:
      return null
  }
}

/**
 * Why "Delete permanently" is refused, per type — goals with entries and
 * accounts with snapshots are never purgeable (AC11.2 / RESTRICT FKs);
 * a rule still carrying ledger occurrences refuses too. Null = purgeable.
 */
export function purgeBlockReason(entry: TrashEntry): string | null {
  switch (entry.entityType) {
    case 'savings_goal':
      return 'Goals with entries can never be permanently deleted — restore it instead.'
    case 'net_worth_account':
      return 'Accounts with snapshots can never be permanently deleted — restore it instead.'
    case 'recurring_rule':
      return 'This rule still has ledger occurrences and cannot be deleted.'
    default:
      return null
  }
}

/**
 * The capped lists' size (the services cap at 200 each and never
 * paginate). When a source returns exactly this many, the page notes the
 * cut-off — the list may continue beyond what is shown.
 */
export const TRASH_CAP = 200

/**
 * Merge the five sources into one newest-deletion-first list (AC14.1).
 * A transaction's deletion instant is its deletedAt (defensively its
 * updatedAt, as the old page rendered). ISO instants compare
 * lexicographically; entries whose instant is missing sort last.
 */
export function mergeTrashRows(
  transactions: TransactionDto[],
  entries: TrashEntry[],
): TrashRow[] {
  return [
    ...transactions.map((transaction) => ({
      source: 'transaction' as const,
      deletedAt: transaction.deletedAt ?? transaction.updatedAt,
      transaction,
    })),
    ...entries.map((entry) => ({
      source: 'entry' as const,
      deletedAt: entry.deletedAt,
      entry,
    })),
  ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
}
