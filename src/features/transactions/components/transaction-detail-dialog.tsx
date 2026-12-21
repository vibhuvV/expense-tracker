import { InvestmentBadge } from '../../../components/investment-badge'
import { useQuery } from '@tanstack/react-query'
import { Repeat } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import {
  formatDay,
  formatTimestamp,
  USER_TIME_ZONE,
} from '../../../components/format'
import { useDateFormat } from '../../../hooks/use-date-format'
import {
  HistoryPanel,
  dayRevisionValue,
  moneyRevisionValue,
  timestampRevisionValue,
} from '../../../components/history-panel'
import { Modal } from '../../../components/modal'
import { Money } from '../../../components/money'
import { getCategoryIcon } from '../../categories/client/appearance'
import { formatMoney } from '../../../lib/money'
import { revisionsQuery } from '../client/queries'
import type { CategorySnapshot, TransactionDto } from '../schema'

interface TransactionDetailDialogProps {
  userId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  transaction: TransactionDto
  onEdit: (transaction: TransactionDto) => void
  /** AC5.9: routes to /recurring?draft=… (wired by the route, not here). */
  onMakeRecurring?: (transaction: TransactionDto) => void
  /** Soft delete (AC3.4); return a user-facing error to keep the dialog open. */
  onDelete: () => Promise<void | string>
  onDeleted: () => void
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1 wrap-anywhere">
      <dt className="text-xs font-semibold tracking-wide text-base-content/70 uppercase">
        {label}
      </dt>
      {children}
    </div>
  )
}

function CategoryChip({ category }: { category: CategorySnapshot | null }) {
  if (!category) {
    return <p className="text-sm text-base-content/60">Uncategorised</p>
  }
  const appearance = getCategoryIcon(category.icon)
  const Icon = appearance?.Icon
  return (
    <p className="flex items-center gap-1.5 text-sm">
      <span
        aria-hidden="true"
        style={{ backgroundColor: category.color }}
        className="size-2.5 shrink-0 rounded-full ring-1 ring-base-content/20"
      />
      {category.name}
      {Icon && (
        <Icon aria-hidden="true" className="size-3.5 text-base-content/60" />
      )}
    </p>
  )
}

/**
 * Detail + history panel (AC3.5). A dialog keeps the list context (and its
 * scroll position) on both phone and desktop; the row button that opens it
 * stays mounted, so focus returns there on close.
 */
export function TransactionDetailDialog({
  userId,
  open,
  onOpenChange,
  transaction,
  onEdit,
  onMakeRecurring,
  onDelete,
  onDeleted,
}: TransactionDetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const close = () => onOpenChange(false)
  const style = useDateFormat()
  // Open/close on prop transitions (never during render: this component
  // also renders on the server, where showModal cannot exist).
  const wasOpen = useRef(false)
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !wasOpen.current) {
      wasOpen.current = true
      dialog.showModal()
    } else if (!open && wasOpen.current) {
      wasOpen.current = false
      dialog.close()
    }
  }, [open])

  const revisions = useQuery({
    ...revisionsQuery(userId, transaction.id),
    enabled: open,
  })

  return (
    <Modal
      dialogRef={dialogRef}
      title="Transaction details"
      className="modal-bottom sm:modal-middle"
      onClose={close}
      footer={
        <>
          {onMakeRecurring && (
            <button
              type="button"
              className="btn"
              onClick={() => onMakeRecurring(transaction)}
            >
              <Repeat aria-hidden="true" className="size-4" />
              Make recurring
            </button>
          )}
          <ConfirmDialog
            trigger={
              <button
                type="button"
                aria-haspopup="dialog"
                className="btn btn-error"
              >
                Delete
              </button>
            }
            title="Delete transaction"
            body="Move this transaction to Trash? It leaves every list and total, and you can restore it from Trash."
            confirmLabel="Move to Trash"
            destructive
            onConfirm={onDelete}
            onConfirmed={onDeleted}
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onEdit(transaction)}
          >
            Edit
          </button>
        </>
      }
    >
      <header className="rounded-box bg-primary/8 p-4 wrap-anywhere">
        <div>
          <p className="text-3xl font-semibold tracking-tight">
            <Money
              value={formatMoney(transaction.amountMinor, transaction.currency)}
            />
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="badge badge-outline badge-sm capitalize">
              {transaction.isRefund ? 'Refund' : transaction.kind}
            </span>
            {transaction.reportingClassification === 'investment' && (
              <InvestmentBadge />
            )}
            {transaction.isRecurring && (
              <span className="badge badge-secondary badge-sm">Recurring</span>
            )}
          </div>
        </div>
      </header>

      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4">
        <Field label="Date">
          <dd className="text-sm tabular-nums">
            {formatDay(transaction.date, style)}
          </dd>
        </Field>
        <Field label="Category">
          <dd>
            {transaction.category && (
              <CategoryChip category={transaction.category} />
            )}
            <p className="text-sm">
              {transaction.kind === 'transfer' ? 'Cash & Bank → ' : ''}
              {transaction.cardName ??
                (transaction.paymentMethod === 'cash_bank' ||
                transaction.kind === 'income'
                  ? 'Cash & Bank'
                  : 'Payment method unknown')}
            </p>
          </dd>
        </Field>
        <Field label="Tags">
          <dd className="flex flex-wrap gap-1">
            {transaction.tags.length === 0 ? (
              <span className="text-sm text-base-content/60">None</span>
            ) : (
              transaction.tags.map((tag) => (
                <span key={tag} className="badge badge-ghost badge-sm">
                  {tag}
                </span>
              ))
            )}
          </dd>
        </Field>
        <Field label="Notes">
          <dd className="text-sm whitespace-pre-wrap">
            {transaction.notes ?? (
              <span className="text-base-content/60">None</span>
            )}
          </dd>
        </Field>
      </dl>
      <p className="mt-4 text-xs text-base-content/75 tabular-nums">
        Recorded {formatTimestamp(transaction.createdAt, USER_TIME_ZONE)} · last
        changed {formatTimestamp(transaction.updatedAt, USER_TIME_ZONE)}
      </p>

      <section
        className="mt-6 border-t border-base-300 pt-5"
        aria-label="History"
      >
        <h3 className="text-base font-semibold">History</h3>
        <HistoryPanel
          revisions={revisions.data}
          pending={revisions.isPending}
          error={revisions.error?.message}
          onRetry={() => void revisions.refetch()}
          fields={{
            kind: { label: 'Type' },
            isInvestment: { label: 'Investment' },
            amountMinor: {
              label: 'Amount',
              format: moneyRevisionValue(transaction.currency),
            },
            currency: { label: 'Currency' },
            date: { label: 'Date', format: dayRevisionValue(style) },
            categoryId: {
              label: 'Category',
              format: (value) =>
                value === null
                  ? 'none'
                  : value === transaction.categoryId
                    ? (transaction.category?.name ?? 'category')
                    : 'previous category',
            },
            notes: { label: 'Note' },
            tags: { label: 'Tags' },
            deletedAt: { label: 'Deleted', format: timestampRevisionValue() },
          }}
        />
      </section>
    </Modal>
  )
}
