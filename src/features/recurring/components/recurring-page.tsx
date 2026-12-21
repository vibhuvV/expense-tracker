import { useInvestmentReporting } from '../../../hooks/use-investment-reporting'
import { InvestmentBadge } from '../../../components/investment-badge'
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Pause, Pencil, Play, Plus, Repeat, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { TooltipButton } from '../../../components/tooltip-button'
import { ConfirmDialog } from '../../../components/confirm-dialog'
import { EmptyState } from '../../../components/empty-state'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import { useDateFormat } from '../../../hooks/use-date-format'
import { useFlash } from '../../../hooks/use-flash'
import { formatDay } from '../../../components/format'
import { formatMoney } from '../../../lib/money'
import { categoriesQuery } from '../../categories/client/queries'
import { invalidateTransactions } from '../../transactions/client/queries'
import type { CategoryDto } from '../../categories/schema'
import { readRecurringError } from '../client/request-error'
import {
  invalidateRecurring,
  openRuleQuery,
  recurringRulesQuery,
  ruleDraftQuery,
} from '../client/queries'
import {
  STATUS_LABELS,
  FREQUENCY_LABELS,
  type CreateRulePayload,
  type UpdateRulePayload,
} from '../client/rule-draft'
import type { RecurringRuleDto, RecurringRuleStatus } from '../schema'
import {
  cancelRule,
  createRule,
  deleteRule,
  pauseRule,
  resumeRule,
  updateRule,
} from '../server/functions'
import { RuleDialog, type RuleDialogHandle } from './rule-dialog'
import { RuleHistoryDialog } from './rule-history-dialog'

const STATUS_TABS: ReadonlyArray<{
  value: RecurringRuleStatus | undefined
  label: string
}> = [
  { value: undefined, label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'cancelled', label: 'Cancelled' },
]

interface RecurringPageProps {
  userId: string
  /** Server-provided today (route loader) — never derived in the browser. */
  today: string
  /** The status filter from the URL; undefined = every status. */
  investmentsOnly?: boolean
  onInvestmentsChange?: (checked: boolean) => void
  status?: RecurringRuleStatus
  onStatusChange: (status: RecurringRuleStatus | undefined) => void
  /** ?draft= transaction id — opens create prefilled (AC5.9). */
  draftTransactionId?: string
  onDraftConsumed: () => void
  /** ?rule= rule id — opens that rule for editing (AC6.4). */
  openRuleId?: string
  onOpenRuleConsumed: () => void
}

/**
 * The recurring-rules page (AC5.5, AC5.6, AC5.8–AC5.10): URL-driven status
 * filter, rule cards with next due and yearly cost, and every lifecycle
 * action. Mutations settle, then invalidate rules + upcoming + transactions
 * together — a resume or create can make the materialiser post a real
 * transaction on the very next read.
 */
export function RecurringPage({
  userId,
  today,
  status,
  onStatusChange,
  investmentsOnly,
  onInvestmentsChange,
  draftTransactionId,
  onDraftConsumed,
  openRuleId,
  onOpenRuleConsumed,
}: RecurringPageProps) {
  const client = useQueryClient()
  const dialog = useRef<RuleDialogHandle>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [flashMessage, flash] = useFlash()

  const investmentReporting = useInvestmentReporting()
  const query = useQuery(
    recurringRulesQuery(userId, { status, investmentsOnly }),
  )
  const items = query.data?.items ?? []

  // Both kinds' active categories for the dialog's picker — loaded only
  // while it is open, exactly like the transactions page.
  const categoryQueries = useQueries({
    queries: [
      {
        ...categoriesQuery(userId, { kind: 'expense', includeArchived: false }),
        enabled: dialogOpen,
      },
      {
        ...categoriesQuery(userId, { kind: 'income', includeArchived: false }),
        enabled: dialogOpen,
      },
    ],
  })
  const categories: Record<'expense' | 'income', CategoryDto[]> = {
    expense: categoryQueries[0].data ?? [],
    income: categoryQueries[1].data ?? [],
  }
  const categoriesPending = categoryQueries.some((entry) => entry.isPending)
  const categoriesError = categoryQueries.find((entry) => entry.isError)?.error
    .message

  // AC5.9 deep link: fetch the draft, then open create prefilled. The
  // dialog reports its open state back, so this fires exactly once per id.
  const draftQuery = useQuery({
    ...ruleDraftQuery(userId, draftTransactionId ?? 'none'),
    enabled: draftTransactionId !== undefined,
  })
  const ruleQuery = useQuery({
    ...openRuleQuery(userId, openRuleId ?? 'none'),
    enabled: openRuleId !== undefined,
  })
  const openedLink = useRef<string | null>(null)
  useEffect(() => {
    const linkId = draftTransactionId ?? openRuleId ?? null
    if (!draftQuery.data && !ruleQuery.data) return
    if (openedLink.current === linkId) return
    openedLink.current = linkId
    if (draftQuery.data) dialog.current?.openCreate(draftQuery.data)
    else if (ruleQuery.data) dialog.current?.openEdit(ruleQuery.data)
  }, [draftQuery.data, ruleQuery.data, draftTransactionId, openRuleId])

  const refresh = () =>
    Promise.all([
      invalidateRecurring(client, userId),
      invalidateTransactions(client, userId),
    ])

  const create = useMutation({
    mutationFn: (value: CreateRulePayload) => createRule({ data: value }),
    onSuccess: async () => {
      await refresh()
      flash('Rule created — it posts from its start date.')
    },
  })
  const update = useMutation({
    mutationFn: (changes: UpdateRulePayload) => updateRule({ data: changes }),
    onSuccess: async () => {
      await refresh()
      flash('Rule updated — future occurrences use the new details.')
    },
  })
  const pause = useMutation({
    mutationFn: (id: string) => pauseRule({ data: { id } }),
    onSuccess: async () => {
      await refresh()
      flash('Rule paused — posting stops until you resume it.')
    },
  })
  const resume = useMutation({
    mutationFn: (id: string) => resumeRule({ data: { id } }),
    onSuccess: async () => {
      await refresh()
      flash('Rule resumed — posting continues from today.')
    },
  })
  const cancel = useMutation({
    mutationFn: (id: string) => cancelRule({ data: { id } }),
    onSuccess: async () => {
      await refresh()
      flash('Rule cancelled — its posted transactions are kept.')
    },
  })
  const remove = useMutation({
    mutationFn: async (id: string) => {
      try {
        await deleteRule({ data: { id } })
      } catch (error) {
        const details = await readRecurringError(
          error,
          'Could not delete the rule.',
        )
        throw new Error(details.message)
      }
    },
    onSuccess: async () => {
      await refresh()
      flash('Rule deleted.')
    },
  })

  const busy =
    create.isPending ||
    update.isPending ||
    pause.isPending ||
    resume.isPending ||
    cancel.isPending ||
    remove.isPending

  const handleDialogClose = (open: boolean) => {
    setDialogOpen(open)
    if (!open) {
      // Consuming the deep link clears it from the URL so a refresh (or a
      // dialog reopen) does not resurrect the draft.
      if (draftTransactionId !== undefined) onDraftConsumed()
      if (openRuleId !== undefined) onOpenRuleConsumed()
    }
  }

  const openCreate = () => dialog.current?.openCreate()

  return (
    <>
      <PageHeader
        title="Recurring"
        description="Bills and income that repeat — posted automatically on their due dates."
        actions={
          <button
            type="button"
            className="btn btn-primary btn-sm"
            aria-haspopup="dialog"
            onClick={openCreate}
          >
            <Plus aria-hidden="true" className="size-4" />
            Create a rule
          </button>
        }
      />

      <div
        role="tablist"
        aria-label="Rule status filter"
        className="tabs tabs-box mb-6 w-fit max-w-full"
      >
        {STATUS_TABS.map((tab) => {
          const selected = status === tab.value
          return (
            <button
              key={tab.label}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              className={`tab ${selected ? 'tab-active' : ''}`}
              onClick={() => onStatusChange(tab.value)}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {onInvestmentsChange && (investmentReporting || investmentsOnly) && (
        <label className="mb-5 flex w-fit cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="checkbox checkbox-primary checkbox-sm"
            checked={!!investmentsOnly}
            onChange={(event) => onInvestmentsChange(event.target.checked)}
          />
          Investments only
        </label>
      )}

      <p role="status" className="sr-only" aria-live="polite">
        {flashMessage}
      </p>
      {flashMessage && (
        <div
          aria-hidden="true"
          className="alert alert-success fixed bottom-24 left-1/2 z-40 w-fit max-w-[calc(100dvw-2rem)] -translate-x-1/2 px-4 py-2 text-sm shadow-lg md:bottom-10"
        >
          {flashMessage}
        </div>
      )}

      {(draftQuery.isError || ruleQuery.isError) && (
        <div className="alert alert-error mb-4 flex flex-wrap justify-between text-sm">
          <p role="alert">
            {draftQuery.error?.message ?? ruleQuery.error?.message}
          </p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onDraftConsumed()
              onOpenRuleConsumed()
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {query.isPending && (
        <div role="status">
          <span className="sr-only">Loading recurring rules…</span>
          <SkeletonList rows={5} />
        </div>
      )}

      {query.isError && (
        <div className="alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">{query.error.message}</p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </div>
      )}

      {query.data &&
        items.length === 0 &&
        (investmentsOnly ? (
          <EmptyState
            icon={Repeat}
            title="No investment rules match"
            body="Clear Investments only or select a different status."
          />
        ) : status === undefined && query.data.total === 0 ? (
          // AC6.5: nothing at all — explain what rules do and point at the
          // header CTA (ONE canonical trigger, the budgets precedent).
          <EmptyState
            icon={Repeat}
            title="No recurring rules yet"
            body="A rule posts a real transaction on every due date — rent on the 1st, salary monthly, that yearly renewal. Press Create a rule above and the calendar starts filling in."
          />
        ) : (
          <EmptyState
            icon={Repeat}
            title={
              status
                ? `No ${STATUS_LABELS[status].toLowerCase()} rules`
                : 'No rules match'
            }
            body={
              status === 'active'
                ? 'Rules appear here while they are active and posting.'
                : status === 'paused'
                  ? 'Pausing stops posting without losing a rule — resume picks up from that day.'
                  : status === 'cancelled'
                    ? 'Cancelling is permanent; cancelled rules stay here for reference.'
                    : 'Try another status filter.'
            }
          />
        ))}

      {items.length > 0 && (
        <>
          {query.data && query.data.total > items.length && (
            <p className="mb-3 text-xs text-base-content/60 tabular-nums">
              Showing {items.length} of {query.data.total} rules.
            </p>
          )}
          <ul className="grid gap-5 xl:grid-cols-2">
            {items.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                userId={userId}
                busy={busy}
                onEdit={() => dialog.current?.openEdit(rule)}
                onPauseToggle={() =>
                  rule.status === 'active'
                    ? pause.mutate(rule.id)
                    : resume.mutate(rule.id)
                }
                onCancel={async () => {
                  try {
                    await cancel.mutateAsync(rule.id)
                  } catch (error) {
                    return error instanceof Error
                      ? error.message
                      : 'Could not cancel the rule.'
                  }
                }}
                onDelete={async () => {
                  try {
                    await remove.mutateAsync(rule.id)
                  } catch (error) {
                    return error instanceof Error
                      ? error.message
                      : 'Could not delete the rule.'
                  }
                }}
              />
            ))}
          </ul>
        </>
      )}

      <RuleDialog
        ref={dialog}
        userId={userId}
        today={today}
        onOpenChange={handleDialogClose}
        categories={categories}
        categoriesPending={categoriesPending}
        categoriesError={categoriesError}
        onCategoriesRetry={() => {
          for (const entry of categoryQueries) void entry.refetch()
        }}
        onCreate={async (value) => {
          await create.mutateAsync(value)
        }}
        onUpdate={async (changes) => {
          await update.mutateAsync(changes)
        }}
      />
    </>
  )
}

interface RuleRowProps {
  rule: RecurringRuleDto
  userId: string
  busy: boolean
  onEdit: () => void
  onPauseToggle: () => void
  onCancel: () => Promise<void | string>
  onDelete: () => Promise<void | string>
}

function RuleRow({
  rule,
  userId,
  busy,
  onEdit,
  onPauseToggle,
  onCancel,
  onDelete,
}: RuleRowProps) {
  const id = `rule-${rule.id}`
  const style = useDateFormat()
  // AC5.10: delete is only for rules that never posted — the server 409
  // carries exact counts, but the DTO already knows, so the hint is exact.
  const deletable = rule.occurrenceCount === 0
  const cancellable = rule.status !== 'cancelled'

  return (
    <li className="min-w-0">
      <article
        aria-labelledby={`${id}-title`}
        className="surface flex h-full flex-col gap-4 p-4 sm:p-5"
      >
        <header className="flex items-start gap-3">
          <span className="tile-icon">
            <Repeat aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h3
              id={`${id}-title`}
              className="text-lg font-semibold tracking-tight wrap-anywhere"
            >
              {rule.title}
            </h3>
            <p className="text-sm text-base-content/75 wrap-anywhere">
              {rule.categoryName} ·{' '}
              {rule.isInvestment ? (
                <InvestmentBadge />
              ) : (
                <span className="capitalize">{rule.kind}</span>
              )}
            </p>
          </div>
          <span
            className={`badge badge-soft badge-sm font-semibold ${rule.status === 'active' ? 'badge-success' : rule.status === 'paused' ? 'badge-warning text-base-content' : 'badge-ghost'}`}
          >
            {STATUS_LABELS[rule.status]}
          </span>
          <RuleHistoryDialog userId={userId} rule={rule} />
        </header>
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <Money
            value={formatMoney(rule.amountMinor, rule.currency)}
            className="text-2xl font-semibold tracking-tight wrap-anywhere"
          />
          <span className="text-sm font-medium text-base-content/75">
            {FREQUENCY_LABELS[rule.frequency]}
          </span>
        </div>
        <dl className="rule-metrics">
          <div className="space-y-0.5">
            <dt className="text-xs text-base-content/75">Next due</dt>
            <dd className="tabular-nums">
              {rule.nextDueDate ? formatDay(rule.nextDueDate, style) : '—'}
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-xs text-base-content/75">
              {rule.kind === 'income'
                ? 'Yearly income'
                : rule.isInvestment
                  ? 'Yearly contributions'
                  : 'Yearly cost'}
            </dt>
            <dd>
              <Money
                value={formatMoney(rule.yearlyCostMinor, rule.currency)}
                className="tabular-nums"
              />
            </dd>
          </div>
          <div className="posting-count">
            <dt className="text-xs text-base-content/75">Posted</dt>
            <dd className="tabular-nums">
              {rule.occurrenceCount === 0
                ? 'Nothing yet'
                : `${rule.occurrenceCount} ${
                    rule.occurrenceCount === 1 ? 'transaction' : 'transactions'
                  }`}
            </dd>
          </div>
        </dl>

        {cancellable && (
          <div className="card-actions-row">
            <button
              type="button"
              className="btn btn-soft btn-primary btn-sm"
              disabled={busy}
              onClick={onEdit}
            >
              <Pencil aria-hidden="true" className="size-4" />
              Edit
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={onPauseToggle}
            >
              {rule.status === 'active' ? (
                <>
                  <Pause aria-hidden="true" className="size-4" />
                  Pause
                </>
              ) : (
                <>
                  <Play aria-hidden="true" className="size-4" />
                  Resume
                </>
              )}
            </button>
            <ConfirmDialog
              trigger={
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                >
                  Cancel rule
                </button>
              }
              title="Cancel rule"
              body={`Cancel “${rule.title}”? No future transactions will be posted. Cancelling is permanent — the rule cannot be reused, resumed or deleted, though its posted transactions are kept.`}
              confirmLabel="Cancel rule"
              destructive
              onConfirm={onCancel}
            />
            {deletable ? (
              <ConfirmDialog
                trigger={
                  <TooltipButton
                    type="button"
                    aria-haspopup="dialog"
                    className="btn btn-ghost btn-square btn-sm enabled:text-error disabled:pointer-events-auto disabled:text-base-content/50"
                    aria-label="Delete"
                    tooltip="Delete rule"
                    disabled={busy}
                  >
                    <Trash2 aria-hidden="true" className="size-4" />
                  </TooltipButton>
                }
                title="Delete rule"
                body={`Delete “${rule.title}” permanently? Only rules that have never posted a transaction can be deleted.`}
                confirmLabel="Delete rule"
                destructive
                onConfirm={onDelete}
              />
            ) : (
              <>
                <TooltipButton
                  type="button"
                  className="btn btn-ghost btn-square btn-sm enabled:text-error disabled:pointer-events-auto disabled:text-base-content/50"
                  aria-label="Delete"
                  tooltip="Posted transactions prevent deletion. Cancel the rule instead."
                  disabled
                  aria-describedby={`${id}-delete-hint`}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                </TooltipButton>
                <p
                  id={`${id}-delete-hint`}
                  className="order-last w-full text-xs text-base-content/75"
                >
                  This rule has posted transactions — cancel it instead of
                  deleting it.
                </p>
              </>
            )}
          </div>
        )}
        {rule.status === 'cancelled' && (
          <p className="text-xs text-base-content/60">
            Cancelled
            {rule.cancelledOn
              ? ` on ${formatDay(rule.cancelledOn, style)}`
              : ''}{' '}
            — cancelled rules are final and cannot be changed.
          </p>
        )}
      </article>
    </li>
  )
}
