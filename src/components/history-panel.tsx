import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { useRef, useState } from 'react'
import type { QueryKey, UseQueryOptions } from '@tanstack/react-query'

import { TooltipButton } from './tooltip-button'
import { formatDay, formatTimestamp, USER_TIME_ZONE } from './format'
import { Modal } from './modal'
import type { DateFormat } from '../features/auth/contracts'
import type { RevisionDto } from '../features/transactions/schema'
import { formatMoney } from '../lib/money'

/**
 * Shared edit-history UI (AC14.2) for every entity with revisions —
 * transactions, recurring rules, budgets, goals and
 * net-worth accounts. The rendering follows the transaction detail
 * dialog's history section: one entry per change with an action badge,
 * a timestamp, and separate rows for changed fields. The data shape
 * is the transactions feature's RevisionDto (the define-once home);
 * this file renders it, it never assumes what the diffs store — every
 * entity supplies its own field labels and value formatters.
 */

/** One diff value's union straight from the contract. */
export type RevisionValue = RevisionDto['diff'][string]['after']

/** How one diff field renders: a human label plus an optional formatter. */
export interface HistoryField {
  /** Human label ('Amount', never the raw 'amountMinor' key). */
  label: string
  /** Formats one diff value; omitted fields use the safe default below. */
  format?: (value: RevisionValue) => string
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

/** Safe rendering for a value no per-field formatter covers. */
export function formatRevisionValue(value: RevisionValue): string {
  if (value === null) return 'none'
  if (Array.isArray(value))
    return value.length === 0 ? 'none' : value.join(', ')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

/** Formatter half for money fields — diffs store integer paise. */
export function moneyRevisionValue(
  currency: string,
): (value: RevisionValue) => string {
  return (value) =>
    typeof value === 'number'
      ? formatMoney(value, currency)
      : formatRevisionValue(value)
}

/** Formatter half for calendar-day fields ('YYYY-MM-DD' strings). */
export function dayRevisionValue(
  style: DateFormat,
): (value: RevisionValue) => string {
  return (value) =>
    typeof value === 'string'
      ? formatDay(value.slice(0, 10), style)
      : formatRevisionValue(value)
}

/** Formatter half for instants (ISO datetimes: deletedAt, archivedAt). */
export function timestampRevisionValue(): (value: RevisionValue) => string {
  return (value) =>
    typeof value === 'string'
      ? formatTimestamp(value, USER_TIME_ZONE)
      : formatRevisionValue(value)
}

interface HistoryPanelProps {
  /** Newest first (the server orders); undefined while not fetched yet. */
  revisions: RevisionDto[] | undefined
  pending: boolean
  /** A fetch failure's user-facing message; a retry button accompanies it. */
  error?: string
  onRetry?: () => void
  /** Per-field labels + formatters for this entity's diffs. */
  fields: Record<string, HistoryField>
}

/**
 * The revision list itself — loading skeleton, error with retry, the
 * 'No changes yet' empty state, then one entry per revision. Rendered
 * inside the feature dialog, which owns fetching and scrolling.
 */
export function HistoryPanel({
  revisions,
  pending,
  error,
  onRetry,
  fields,
}: HistoryPanelProps) {
  if (pending) {
    return (
      <div role="status" className="mt-2 space-y-2" aria-live="polite">
        <span className="sr-only">Loading history…</span>
        <div className="skeleton h-4 w-2/3" />
        <div className="skeleton h-4 w-1/2" />
      </div>
    )
  }

  if (error !== undefined) {
    return (
      <div className="mt-2 flex items-center justify-between gap-2 text-sm">
        <p role="alert" className="text-error">
          {error}
        </p>
        {onRetry && (
          <button type="button" className="btn btn-xs" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    )
  }

  if (!revisions || revisions.length === 0) {
    return (
      <p className="mt-2 text-sm text-base-content/60">
        {revisions === undefined ? 'History unavailable.' : 'No changes yet.'}
      </p>
    )
  }

  return (
    <ol aria-live="polite" className="mt-4 space-y-4">
      {revisions.map((revision) => (
        <li
          key={revision.id}
          className="relative border-l-2 border-primary/20 pl-4 ml-1"
        >
          <span
            aria-hidden="true"
            className="absolute -left-[6px] top-1.5 size-2.5 rounded-full bg-primary ring-4 ring-base-100"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`badge badge-soft badge-sm font-semibold ${ACTION_BADGES[revision.action]}`}
            >
              {ACTION_LABELS[revision.action]}
            </span>
            <time
              dateTime={revision.createdAt}
              className="text-xs text-base-content/75 tabular-nums"
            >
              {formatTimestamp(revision.createdAt, USER_TIME_ZONE)}
            </time>
          </div>
          <dl className="mt-2 divide-y divide-base-300/60 rounded-xl bg-base-200/60 px-3 text-sm empty:hidden">
            {Object.entries(revision.diff).map(([field, change]) => {
              const meta = fields[field]
              const format = meta?.format ?? formatRevisionValue
              return (
                <div
                  key={field}
                  className="grid grid-cols-[minmax(4rem,30%)_1fr] gap-3 py-2 wrap-anywhere"
                >
                  <dt className="font-medium text-base-content/75">
                    {meta?.label ?? field}
                  </dt>
                  <dd className="min-w-0 tabular-nums">
                    {revision.action !== 'create' && (
                      <span className="text-base-content/70">
                        {format(change.before)} →{' '}
                      </span>
                    )}
                    <span className="font-medium">{format(change.after)}</span>
                  </dd>
                </div>
              )
            })}
          </dl>
        </li>
      ))}
    </ol>
  )
}

interface HistoryDialogProps<TQueryKey extends QueryKey = QueryKey> {
  /** The dialog's accessible name — name the entity, not just 'History'. */
  title: string
  /** The icon-only trigger's accessible label. */
  triggerLabel: string
  /**
   * The feature's own revisions query factory result. Fetched only while
   * the dialog is open; the caller's mutation invalidations reach it
   * through the feature's key root (the factories nest revisions under
   * it), so a reopened dialog shows fresh history.
   */
  query: UseQueryOptions<RevisionDto[], Error, RevisionDto[], TQueryKey>
  /** Per-field labels + formatters for this entity's diffs. */
  fields: Record<string, HistoryField>
}

/**
 * A row's History icon button opening the shared Modal with the
 * entity's revision list. The trigger stays mounted (focus returns to
 * it on close); the query is enabled only while open, so lists never
 * fetch history for their every row up front.
 */
export function HistoryDialog<TQueryKey extends QueryKey = QueryKey>({
  title,
  triggerLabel,
  query,
  fields,
}: HistoryDialogProps<TQueryKey>) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)

  const revisions = useQuery({ ...query, enabled: open })

  // showModal must run synchronously inside the user gesture (the Modal's
  // documented contract); enabling the query in the same handler is fine —
  // it starts fetching on the render this click triggers.
  const openDialog = () => {
    setOpen(true)
    dialogRef.current?.showModal()
  }

  return (
    <>
      <TooltipButton
        ref={triggerRef}
        type="button"
        className="btn btn-ghost btn-square btn-sm"
        aria-haspopup="dialog"
        aria-label={triggerLabel}

        onClick={openDialog}
      >
        <History aria-hidden="true" className="size-4" />
      </TooltipButton>
      <Modal
        dialogRef={dialogRef}
        title={title}
        className="modal-bottom sm:modal-middle"
        onClose={() => {
          setOpen(false)
          triggerRef.current?.focus()
        }}
      >
        <HistoryPanel
          revisions={revisions.data}
          pending={revisions.isPending}
          error={revisions.error?.message}
          onRetry={() => void revisions.refetch()}
          fields={fields}
        />
      </Modal>
    </>
  )
}
