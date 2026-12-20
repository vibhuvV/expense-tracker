import { ArrowLeftRight } from 'lucide-react'

import { EmptyState } from '../../../components/empty-state'
import { formatMonthHeading } from '../../../components/format'
import type { TransactionKind } from '../schema'

interface TransactionsEmptyStateProps {
  /** The kind filter from the URL; undefined = all kinds. */
  kind?: TransactionKind
  /** The month being viewed ('YYYY-MM') — the list query is month-scoped. */
  month: string
  /** Whether any search filter (q, range, amounts, categories, tags,
   * recurring) is active — an empty list then means "no match", not
   * "nothing recorded" (AC12.2). */
  filtered?: boolean
  /** Opens the quick-add dialog, receiving the active kind filter so the
   * dialog can preselect the matching kind radio. */
  onAdd: (kind?: TransactionKind) => void
  /** Strips every filter back to the bare month view. */
  onClearFilters?: () => void
}

const COPY = {
  transfer: { title: 'No card repayments yet', noun: 'card repayment' },
  all: { title: 'No transactions yet', noun: 'transaction' },
  expense: { title: 'No expenses yet', noun: 'expense' },
  income: { title: 'No income yet', noun: 'income' },
} as const

/**
 * The transactions list's empty state, aware of every URL filter (AC3.8,
 * AC12.2): with only the kind filter (or nothing) active the copy names the
 * kind and the month; with any search filter active the copy names the
 * filters and offers "Clear filters" — an empty list under active filters
 * means no match, not an empty month.
 */
export function TransactionsEmptyState({
  kind,
  month,
  filtered,
  onAdd,
  onClearFilters,
}: TransactionsEmptyStateProps) {
  if (filtered) {
    return (
      <EmptyState
        icon={ArrowLeftRight}
        title="No transactions match the current filters"
        body="Try widening the search, dates, amounts or categories — or clear the filters to see the whole month."
        action={
          onClearFilters && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onClearFilters}
            >
              Clear filters
            </button>
          )
        }
      />
    )
  }
  const { title, noun } = COPY[kind ?? 'all']
  return (
    <EmptyState
      icon={ArrowLeftRight}
      title={title}
      body={`Nothing recorded in ${formatMonthHeading(month)} — add your first ${noun}, or pick another month.`}
      action={
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => onAdd(kind)}
        >
          Add your first {noun}
        </button>
      }
    />
  )
}
