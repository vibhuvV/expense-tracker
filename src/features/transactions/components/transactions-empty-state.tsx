import { ArrowLeftRight } from 'lucide-react'

import { EmptyState } from '../../../components/empty-state'
import { formatMonthHeading } from '../../../components/format'
import type { TransactionKind } from '../schema'

interface TransactionsEmptyStateProps {
  /** The kind filter from the URL; undefined = all kinds. */
  kind?: TransactionKind
  /** The month being viewed ('YYYY-MM') — the list query is month-scoped. */
  month: string
  /** Opens the quick-add dialog, receiving the active kind filter so the
   * dialog can preselect the matching kind radio. */
  onAdd: (kind?: TransactionKind) => void
}

const COPY = {
  all: { title: 'No transactions yet', noun: 'transaction' },
  expense: { title: 'No expenses yet', noun: 'expense' },
  income: { title: 'No income yet', noun: 'income' },
} as const

/**
 * The transactions list's empty state, aware of both URL filters (AC3.8):
 * the copy names the active kind filter ("first expense/income/transaction")
 * and the month — the list always queries one month, so an empty list can
 * mean an empty month, and "pick another month" is part of the message.
 */
export function TransactionsEmptyState({
  kind,
  month,
  onAdd,
}: TransactionsEmptyStateProps) {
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
