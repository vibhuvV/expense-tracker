import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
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
import { getCategoryIcon } from '../../categories/client/appearance'
import { formatMoney } from '../../../lib/money'
import { useDateFormat } from '../../../hooks/use-date-format'
import { useFlash } from '../../../hooks/use-flash'
import {
  invalidateTransactions,
  transactionsTrashQuery,
} from '../client/queries'
import { purgeTransaction, restoreTransaction } from '../server/functions'

interface TrashPageProps {
  userId: string
  /** Router link supplied by the route (features stay router-free). */
  backSlot?: ReactNode
}

/**
 * Trash (AC3.4): soft-deleted transactions, newest deletion first, each with
 * Restore and a destructive "Delete forever" (purge is only reachable from
 * here, so a live row can never be hard-deleted directly).
 */
export function TrashPage({ userId, backSlot }: TrashPageProps) {
  const client = useQueryClient()
  const [flashMessage, flash] = useFlash()
  const style = useDateFormat()
  const query = useInfiniteQuery(
    transactionsTrashQuery(userId, { pageSize: 50 }),
  )
  const items = query.data?.pages.flatMap((page) => page.items) ?? []

  const refresh = () => invalidateTransactions(client, userId)
  const restore = useMutation({
    mutationFn: (id: string) => restoreTransaction({ data: { id } }),
    onSuccess: async () => {
      await refresh()
      flash('Restored — the transaction is back in your lists.')
    },
  })
  const purge = useMutation({
    mutationFn: (id: string) => purgeTransaction({ data: { id } }),
    onSuccess: async () => {
      await refresh()
      flash('Deleted forever.')
    },
  })
  const busy = restore.isPending || purge.isPending

  return (
    <>
      <PageHeader
        title="Trash"
        description="Deleted transactions stay here until you restore them or delete them forever."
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

      {query.isPending && (
        <div role="status">
          <span className="sr-only">Loading Trash…</span>
          <SkeletonList />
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

      {query.data && items.length === 0 && (
        <EmptyState
          icon={Trash2}
          title="Trash is empty"
          body="When you delete a transaction it waits here, out of every list and total, until you restore it."
        />
      )}

      {items.length > 0 && (
        <ul className="space-y-2">
          {items.map((item) => {
            const appearance = item.category
              ? getCategoryIcon(item.category.icon)
              : undefined
            const Icon = appearance?.Icon
            return (
              <li key={item.id}>
                <article
                  className="flex flex-wrap items-center justify-between gap-2 rounded-box border border-base-300 bg-base-100 p-3"
                  aria-label={`${item.kind} of ${formatMoney(item.amountMinor, item.currency)}, deleted ${formatTimestamp(item.deletedAt ?? item.updatedAt, USER_TIME_ZONE)}`}
                >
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
                        {item.category?.name ?? 'Uncategorised'}
                        {item.notes ? ` · ${item.notes}` : ''}
                      </p>
                      <p className="text-xs text-base-content/60 tabular-nums">
                        {formatDay(item.date, style)} · deleted{' '}
                        {formatTimestamp(
                          item.deletedAt ?? item.updatedAt,
                          USER_TIME_ZONE,
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Money
                      value={`${item.kind === 'income' ? '+' : ''}${formatMoney(item.amountMinor, item.currency)}`}
                      className={`text-sm font-medium ${item.kind === 'income' ? 'text-success' : ''}`}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`Restore this ${item.kind}`}
                      disabled={busy}
                      onClick={() => restore.mutate(item.id)}
                    >
                      Restore
                    </button>
                    <ConfirmDialog
                      trigger={
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          aria-label="Delete forever"
                          disabled={busy}
                          className="btn btn-ghost btn-sm text-error"
                        >
                          Delete forever
                        </button>
                      }
                      title="Delete forever"
                      body="Permanently delete this transaction? Its history stays, but the row itself cannot come back."
                      confirmLabel="Delete forever"
                      destructive
                      onConfirm={async () => {
                        try {
                          await purge.mutateAsync(item.id)
                        } catch {
                          return 'Could not delete the transaction. Try again.'
                        }
                      }}
                    />
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
      )}

      {query.hasNextPage && (
        <button
          type="button"
          className="btn btn-outline btn-sm mt-4 w-full"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? (
            <span
              className="loading loading-spinner size-4"
              aria-hidden="true"
            />
          ) : null}
          Load more
        </button>
      )}
    </>
  )
}
