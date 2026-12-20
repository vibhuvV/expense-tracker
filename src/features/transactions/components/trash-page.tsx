import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { isMoneyIn, paymentLabel, transactionTitle } from '../client/display'
import type { ReactNode } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import { EmptyState } from '../../../components/empty-state'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import {
  formatDay,
  formatTimestamp,
  USER_TIME_ZONE,
} from '../../../components/format'
import { Money } from '../../../components/money'
import {
  budgetTrashQuery,
  invalidateBudgets,
} from '../../budgets/client/queries'
import { purgeBudget, restoreBudget } from '../../budgets/server/functions'
import { getCategoryIcon } from '../../categories/client/appearance'
import { goalTrashQuery, invalidateGoals } from '../../goals/client/queries'
import { purgeGoal, unarchiveGoal } from '../../goals/server/functions'
import type { QueryClient } from '@tanstack/react-query'
import {
  invalidateNetWorth,
  netWorthTrashQuery,
} from '../../net-worth/client/queries'
import {
  purgeNetWorthAccount,
  unarchiveNetWorthAccount,
} from '../../net-worth/server/functions'
import {
  invalidateRecurring,
  ruleTrashQuery,
} from '../../recurring/client/queries'
import { purgeRule, restoreRule } from '../../recurring/server/functions'
import { formatMoney } from '../../../lib/money'
import { useDateFormat } from '../../../hooks/use-date-format'
import { useFlash } from '../../../hooks/use-flash'
import {
  invalidateTransactions,
  transactionsTrashQuery,
} from '../client/queries'
import {
  emptyTrash,
  purgeTransaction,
  restoreTransaction,
} from '../server/functions'
import {
  mergeTrashRows,
  purgeBlockReason,
  restoreBlockReason,
  TRASH_CAP,
  TRASH_TYPE_LABELS,
  type TrashEntry,
  type TrashEntryType,
  type TrashRow,
} from './trash-model'

interface TrashPageProps {
  userId: string
  /** Router link supplied by the route (features stay router-free). */
  backSlot?: ReactNode
}

const BADGE_TONES: Record<TrashEntryType | 'transaction', string> = {
  transaction: 'badge-neutral',
  recurring_rule: 'badge-info',
  budget: 'badge-warning',
  savings_goal: 'badge-success',
  net_worth_account: 'badge-accent',
}

const RESTORED_MESSAGES: Record<TrashEntryType | 'transaction', string> = {
  transaction: 'Restored — the transaction is back in your lists.',
  recurring_rule: 'Restored — the rule is back in your rules list.',
  budget: 'Restored — the budget is back in its months.',
  savings_goal: 'Restored — the goal is back in your goals.',
  net_worth_account: 'Restored — the account is back in your net worth.',
}

/** The feature aggregate a row belongs to — restoring or purging it moves
 * that feature's lists AND its Trash (each helper also refreshes the
 * health score, AC14.3 keeps reports honest automatically). */
function refreshOf(
  row: TrashRow,
): (client: QueryClient, userId: string) => Promise<unknown> {
  if (row.source === 'transaction') return invalidateTransactions
  switch (row.entry.entityType) {
    case 'recurring_rule':
      return invalidateRecurring
    case 'budget':
      return invalidateBudgets
    case 'savings_goal':
      return invalidateGoals
    case 'net_worth_account':
      return invalidateNetWorth
  }
}

/**
 * The unified Trash (AC14.1): deleted transactions, recurring rules,
 * budgets, goals and accounts in one newest-deletion-first list, each row
 * with Restore and a destructive "Delete permanently" (guarded by the
 * services' canRestore/canPurge flags — the reasons render on the
 * disabled controls). Purge is only reachable from here, so a live row
 * can never be hard-deleted directly. "Empty trash" scopes to
 * transactions, the only entity the server can purge in bulk.
 */
export function TrashPage({ userId, backSlot }: TrashPageProps) {
  const client = useQueryClient()
  const [flashMessage, flash] = useFlash()
  const style = useDateFormat()

  // Transactions keep their cursor pagination; the other four features
  // return one capped list each (newest deletion first, 200 max).
  const transactions = useInfiniteQuery(
    transactionsTrashQuery(userId, { pageSize: 50 }),
  )
  const rules = useQuery(ruleTrashQuery(userId))
  const budgets = useQuery(budgetTrashQuery(userId))
  const goals = useQuery(goalTrashQuery(userId))
  const accounts = useQuery(netWorthTrashQuery(userId))

  const txItems = transactions.data?.pages.flatMap((page) => page.items) ?? []
  const entries: TrashEntry[] = [
    ...(rules.data ?? []),
    ...(budgets.data ?? []),
    ...(goals.data ?? []),
    ...(accounts.data ?? []),
  ]
  const rows = mergeTrashRows(txItems, entries)

  /** The five sources as one flat view for the loading/error/cap notes. */
  const sources = [
    {
      capLabel: 'deleted transactions',
      isPending: transactions.isPending,
      isError: transactions.isError,
      isFetching: transactions.isFetching,
      refetch: () => transactions.refetch(),
      itemCount: transactions.data ? txItems.length : undefined,
    },
    {
      capLabel: 'deleted rules',
      isPending: rules.isPending,
      isError: rules.isError,
      isFetching: rules.isFetching,
      refetch: () => rules.refetch(),
      itemCount: rules.data?.length,
    },
    {
      capLabel: 'deleted budgets',
      isPending: budgets.isPending,
      isError: budgets.isError,
      isFetching: budgets.isFetching,
      refetch: () => budgets.refetch(),
      itemCount: budgets.data?.length,
    },
    {
      capLabel: 'deleted goals',
      isPending: goals.isPending,
      isError: goals.isError,
      isFetching: goals.isFetching,
      refetch: () => goals.refetch(),
      itemCount: goals.data?.length,
    },
    {
      capLabel: 'deleted accounts',
      isPending: accounts.isPending,
      isError: accounts.isError,
      isFetching: accounts.isFetching,
      refetch: () => accounts.refetch(),
      itemCount: accounts.data?.length,
    },
  ]
  const failures = sources.filter((source) => source.isError)
  const initialLoad = sources.some((source) => source.isPending)
  // Only the four capped lists can hit the cap — transactions paginate.
  const capped = sources.filter(
    (source) =>
      source.capLabel !== 'deleted transactions' &&
      source.itemCount === TRASH_CAP,
  )

  const restore = useMutation({
    mutationFn: async (row: TrashRow): Promise<unknown> => {
      if (row.source === 'transaction') {
        return restoreTransaction({ data: { id: row.transaction.id } })
      }
      const id = row.entry.entityId
      switch (row.entry.entityType) {
        case 'recurring_rule':
          return restoreRule({ data: { id } })
        case 'budget':
          return restoreBudget({ data: { id } })
        case 'savings_goal':
          return unarchiveGoal({ data: { id } })
        case 'net_worth_account':
          return unarchiveNetWorthAccount({ data: { id } })
      }
    },
    onSuccess: async (_data, row) => {
      await refreshOf(row)(client, userId)
      flash(
        RESTORED_MESSAGES[
          row.source === 'transaction' ? 'transaction' : row.entry.entityType
        ],
      )
    },
  })
  const purge = useMutation({
    mutationFn: async (row: TrashRow): Promise<unknown> => {
      if (row.source === 'transaction') {
        return purgeTransaction({ data: { id: row.transaction.id } })
      }
      const id = row.entry.entityId
      switch (row.entry.entityType) {
        case 'recurring_rule':
          return purgeRule({ data: { id } })
        case 'budget':
          return purgeBudget({ data: { id } })
        case 'savings_goal':
          return purgeGoal({ data: { id } })
        case 'net_worth_account':
          return purgeNetWorthAccount({ data: { id } })
      }
    },
    onSuccess: async (_data, row) => {
      await refreshOf(row)(client, userId)
      flash(
        row.source === 'transaction'
          ? 'Deleted forever.'
          : `The ${TRASH_TYPE_LABELS[row.entry.entityType].toLowerCase()} was deleted permanently.`,
      )
    },
  })
  const emptyTrashMutation = useMutation({
    mutationFn: () => emptyTrash(),
    onSuccess: async ({ count }) => {
      await invalidateTransactions(client, userId)
      flash(
        `Transactions trash emptied — ${count} ${count === 1 ? 'transaction' : 'transactions'} removed.`,
      )
    },
  })
  const busy =
    restore.isPending || purge.isPending || emptyTrashMutation.isPending

  return (
    <>
      <PageHeader
        title="Trash"
        description="Deleted transactions, rules, budgets, goals and accounts wait here until you restore them or delete them forever."
        actions={backSlot}
      />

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

      {failures.map(({ capLabel, isFetching, refetch }) => (
        <div
          key={capLabel}
          className="alert alert-error mb-2 flex flex-wrap justify-between text-sm"
        >
          <p role="alert">Could not load the {capLabel}.</p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            Try again
          </button>
        </div>
      ))}

      {initialLoad && (
        <div role="status">
          <span className="sr-only">Loading Trash…</span>
          <SkeletonList />
        </div>
      )}

      {!initialLoad && failures.length === 0 && rows.length === 0 && (
        <EmptyState
          icon={Trash2}
          title="Trash is empty"
          body="When you delete a transaction, rule, budget, goal or account it waits here, out of every list and total, until you restore it or delete it forever."
        />
      )}

      {rows.length > 0 && (
        <ul className="space-y-2">
          {rows.map((row) =>
            row.source === 'transaction' ? (
              <TransactionRow
                key={row.transaction.id}
                row={row}
                style={style}
                busy={busy}
                onRestore={() => restore.mutate(row)}
                onPurge={async () => {
                  try {
                    await purge.mutateAsync(row)
                  } catch {
                    return 'Could not delete the transaction. Try again.'
                  }
                }}
              />
            ) : (
              <EntryRow
                key={`${row.entry.entityType}:${row.entry.entityId}`}
                row={row}
                busy={busy}
                onRestore={() => restore.mutate(row)}
                onPurge={async () => {
                  try {
                    await purge.mutateAsync(row)
                  } catch {
                    return `Could not delete the ${TRASH_TYPE_LABELS[row.entry.entityType].toLowerCase()}. Try again.`
                  }
                }}
              />
            ),
          )}
        </ul>
      )}

      {capped.map(({ capLabel }) => (
        <p key={capLabel} className="mt-2 text-xs text-base-content/60">
          Showing the first {TRASH_CAP} {capLabel} — older ones are not listed.
        </p>
      ))}

      {transactions.hasNextPage && (
        <button
          type="button"
          className="btn btn-outline btn-sm mt-4 w-full"
          disabled={transactions.isFetchingNextPage}
          onClick={() => void transactions.fetchNextPage()}
        >
          {transactions.isFetchingNextPage ? (
            <span
              className="loading loading-spinner size-4"
              aria-hidden="true"
            />
          ) : null}
          Load more
        </button>
      )}

      {transactions.isSuccess && txItems.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-box border border-base-300 bg-base-100 px-3 py-2">
          <ConfirmDialog
            trigger={
              <button
                type="button"
                className="btn btn-error btn-sm h-auto py-1"
                disabled={busy}
                aria-haspopup="dialog"
              >
                <span className="flex flex-col items-start leading-tight">
                  <span>Empty trash</span>
                  <span className="text-xs font-normal opacity-80">
                    removes all deleted transactions
                  </span>
                </span>
              </button>
            }
            title="Empty the transactions trash"
            body={`This permanently deletes every deleted transaction — the ${txItems.length} listed here${transactions.hasNextPage ? ' and any not yet loaded' : ''}. Generated ones are unlinked from their rules first, so the rules keep their history. Nothing comes back afterwards.`}
            confirmLabel="Empty trash"
            destructive
            onConfirm={async () => {
              try {
                await emptyTrashMutation.mutateAsync()
              } catch {
                return 'Could not empty the trash. Try again.'
              }
            }}
          />
          <p className="text-xs text-base-content/60">
            Transactions only — rules, budgets, goals and accounts are deleted
            permanently one row at a time.
          </p>
        </div>
      )}
    </>
  )
}

interface RowActionsProps {
  busy: boolean
  onRestore: () => void
  onPurge: () => Promise<string | void>
}

/** A soft-deleted transaction — the rich row the Trash always had, now
 * under the unified list (the accessible names carry the e2e journey). */
function TransactionRow({
  row,
  style,
  busy,
  onRestore,
  onPurge,
}: {
  row: Extract<TrashRow, { source: 'transaction' }>
  style: ReturnType<typeof useDateFormat>
} & RowActionsProps) {
  const item = row.transaction
  const appearance = item.category
    ? getCategoryIcon(item.category.icon)
    : undefined
  const Icon = appearance?.Icon
  return (
    <li>
      <article
        className="flex flex-wrap items-center justify-between gap-2 rounded-box border border-base-300 bg-base-100 p-3"
        aria-label={`${item.kind} of ${formatMoney(item.amountMinor, item.currency)}, deleted ${formatTimestamp(row.deletedAt, USER_TIME_ZONE)}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`badge badge-outline badge-sm shrink-0 ${BADGE_TONES.transaction}`}
          >
            {TRASH_TYPE_LABELS.transaction}
          </span>
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-9 shrink-0 place-items-center rounded-full bg-base-200">
              {Icon && (
                <Icon
                  aria-hidden="true"
                  className="size-4 text-base-content/70"
                />
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {transactionTitle(item)}
                {item.notes ? ` · ${item.notes}` : ''}
              </p>
              <p className="text-xs text-base-content/60 tabular-nums">
                {paymentLabel(item)} · {formatDay(item.date, style)} · deleted{' '}
                {formatTimestamp(row.deletedAt, USER_TIME_ZONE)}
              </p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Money
            value={`${isMoneyIn(item) ? '+' : ''}${formatMoney(item.amountMinor, item.currency)}`}
            className={`text-sm font-medium ${isMoneyIn(item) ? 'text-success' : ''}`}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Restore this ${item.kind}`}
            disabled={busy}
            onClick={onRestore}
          >
            Restore
          </button>
          <ConfirmDialog
            trigger={
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label="Delete permanently"
                disabled={busy}
                className="btn btn-ghost btn-sm text-error"
              >
                Delete forever
              </button>
            }
            title="Delete permanently"
            body="Permanently delete this transaction? Its history stays, but the row itself cannot come back."
            confirmLabel="Delete permanently"
            destructive
            onConfirm={onPurge}
          />
        </div>
      </article>
    </li>
  )
}

/** A deleted rule, budget, goal or account — badge, label, the deletion
 * instant rendered in the user's zone through formatTimestamp (the same
 * sanctioned instant display TransactionRow uses: no browser-side
 * instant→day slicing) and the guarded actions. */
function EntryRow({
  row,
  busy,
  onRestore,
  onPurge,
}: {
  row: Extract<TrashRow, { source: 'entry' }>
} & RowActionsProps) {
  const entry = row.entry
  const typeLabel = TRASH_TYPE_LABELS[entry.entityType]
  const deletedLabel = formatTimestamp(row.deletedAt, USER_TIME_ZONE)
  const restoreReason = entry.canRestore ? null : restoreBlockReason(entry)
  const purgeReason = entry.canPurge ? null : purgeBlockReason(entry)
  return (
    <li>
      <article
        className="flex flex-wrap items-center justify-between gap-2 rounded-box border border-base-300 bg-base-100 p-3"
        aria-label={`${typeLabel}: ${entry.label}, deleted ${deletedLabel}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`badge badge-outline badge-sm shrink-0 ${BADGE_TONES[entry.entityType]}`}
          >
            {typeLabel}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{entry.label}</p>
            <p className="text-xs text-base-content/60 tabular-nums">
              Deleted {deletedLabel}
            </p>
            {(restoreReason ?? purgeReason) && (
              <p className="text-xs text-error/80">
                {restoreReason ?? purgeReason}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !entry.canRestore}
            title={restoreReason ?? undefined}
            onClick={onRestore}
          >
            Restore
          </button>
          {entry.canPurge ? (
            <ConfirmDialog
              trigger={
                <button
                  type="button"
                  aria-haspopup="dialog"
                  disabled={busy}
                  className="btn btn-ghost btn-sm text-error"
                >
                  Delete permanently
                </button>
              }
              title={`Delete the ${typeLabel.toLowerCase()} permanently`}
              body={`Permanently delete "${entry.label}"? It cannot come back.`}
              confirmLabel="Delete permanently"
              destructive
              onConfirm={onPurge}
            />
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-sm text-error"
              disabled
              title={purgeReason ?? undefined}
            >
              Delete permanently
            </button>
          )}
        </div>
      </article>
    </li>
  )
}
