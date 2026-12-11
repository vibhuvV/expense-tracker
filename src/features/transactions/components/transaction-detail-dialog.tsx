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
import { Money } from '../../../components/money'
import { getCategoryIcon } from '../../categories/client/appearance'
import { formatMoney } from '../../../lib/money'
import { revisionsQuery } from '../client/queries'
import type { CategorySnapshot, RevisionDto, TransactionDto } from '../schema'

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
    <div className="space-y-0.5">
      <p className="text-xs font-medium tracking-wide text-base-content/60 uppercase">
        {label}
      </p>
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

const ACTION_LABELS = {
  create: 'Created',
  update: 'Edited',
  delete: 'Moved to Trash',
  restore: 'Restored',
} as const

const ACTION_BADGES = {
  create: 'badge-success',
  update: 'badge-info',
  delete: 'badge-error',
  restore: 'badge-warning',
} as const

const FIELD_LABELS: Record<string, string> = {
  kind: 'Type',
  amountMinor: 'Amount',
  currency: 'Currency',
  date: 'Date',
  categoryId: 'Category',
  notes: 'Note',
  tags: 'Tags',
  deletedAt: 'Deleted',
}

/**
 * Formats one revision-diff value for display. Category IDs resolve against
 * the CURRENT snapshot only — history keeps ids, and renamed/deleted
 * categories fall back to a neutral word rather than a bare uuid.
 */
function formatRevisionValue(
  field: string,
  value: RevisionDto['diff'][string]['after'],
  transaction: TransactionDto,
): string {
  if (value === null) return 'none'
  if (Array.isArray(value))
    return value.length === 0 ? 'none' : value.join(', ')
  if (field === 'amountMinor' && typeof value === 'number')
    return formatMoney(value, transaction.currency)
  if (field === 'categoryId') {
    return value === transaction.categoryId
      ? (transaction.category?.name ?? 'category')
      : 'previous category'
  }
  if (field === 'deletedAt' && typeof value === 'string')
    return formatTimestamp(value, USER_TIME_ZONE)
  return String(value)
}

/** One line per changed field: 'Note: coffee run' or 'Amount: ₹100.00 → ₹150.00'. */
function describeRevision(
  revision: RevisionDto,
  transaction: TransactionDto,
): string {
  return Object.entries(revision.diff)
    .map(([field, change]) => {
      const label = FIELD_LABELS[field] ?? field
      if (revision.action === 'create')
        return `${label}: ${formatRevisionValue(field, change.after, transaction)}`
      return `${label}: ${formatRevisionValue(field, change.before, transaction)} → ${formatRevisionValue(field, change.after, transaction)}`
    })
    .join(' · ')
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
    <dialog
      ref={dialogRef}
      className="modal modal-bottom sm:modal-middle"
      aria-labelledby={`transaction-detail-title-${transaction.id}`}
      onClose={close}
    >
      <div className="modal-box">
        <h2
          id={`transaction-detail-title-${transaction.id}`}
          className="text-lg font-semibold"
        >
          Transaction details
        </h2>
        <header className="mt-3 flex items-start justify-between gap-3">
          <div>
            <p className="text-xl font-semibold">
              <Money
                value={formatMoney(
                  transaction.amountMinor,
                  transaction.currency,
                )}
              />
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="badge badge-outline badge-sm capitalize">
                {transaction.kind}
              </span>
              {transaction.isRecurring && (
                <span className="badge badge-secondary badge-sm">
                  Recurring
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-square btn-ghost btn-sm"
            aria-label="Close details"
            onClick={close}
          >
            ×
          </button>
        </header>

        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4">
          <Field label="Date">
            <dd className="text-sm tabular-nums">
              {formatDay(transaction.date)}
            </dd>
          </Field>
          <Field label="Category">
            <dd>
              <CategoryChip category={transaction.category} />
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
        <p className="mt-4 text-xs text-base-content/60 tabular-nums">
          Recorded {formatTimestamp(transaction.createdAt, USER_TIME_ZONE)} ·
          last changed {formatTimestamp(transaction.updatedAt, USER_TIME_ZONE)}
        </p>

        <section
          className="mt-6 border-t border-base-300 pt-5"
          aria-label="History"
        >
          <h3 className="text-sm font-semibold">History</h3>
          {revisions.isPending && (
            <div role="status" className="mt-2 space-y-2" aria-live="polite">
              <span className="sr-only">Loading history…</span>
              <div className="skeleton h-4 w-2/3" />
              <div className="skeleton h-4 w-1/2" />
            </div>
          )}
          {revisions.isError && (
            <div className="mt-2 flex items-center justify-between gap-2 text-sm">
              <p role="alert" className="text-error">
                {revisions.error.message}
              </p>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => void revisions.refetch()}
              >
                Try again
              </button>
            </div>
          )}
          {revisions.data && (
            <ol className="mt-3 max-h-64 space-y-4 overflow-y-auto pr-1">
              {revisions.data.map((revision) => (
                <li
                  key={revision.id}
                  className="border-l-2 border-base-300 pl-3 text-sm"
                >
                  <p className="flex flex-wrap items-center gap-2">
                    <span
                      className={`badge badge-sm ${ACTION_BADGES[revision.action]}`}
                    >
                      {ACTION_LABELS[revision.action]}
                    </span>
                    <span className="text-xs text-base-content/60 tabular-nums">
                      {formatTimestamp(revision.createdAt, USER_TIME_ZONE)}
                    </span>
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-base-content/80 break-words">
                    {describeRevision(revision, transaction)}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>

        <div className="modal-action mt-6 flex-wrap">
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
        </div>
      </div>
    </dialog>
  )
}
