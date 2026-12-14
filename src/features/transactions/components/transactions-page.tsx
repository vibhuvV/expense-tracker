import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQueryClient,
} from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { MonthNav } from '../../../components/month-nav'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import { useFlash } from '../../../hooks/use-flash'
import { useDateFormat } from '../../../hooks/use-date-format'
import { useHotkey } from '../../../hooks/use-hotkey'
import { formatDay, monthOf } from '../../../components/format'
import { formatMoney } from '../../../lib/money'
import { categoriesQuery } from '../../categories/client/queries'
import {
  collectRecentTransactions,
  tagSuggestions as collectTagSuggestions,
} from '../client/recent'
import { invalidateTransactions, transactionsQuery } from '../client/queries'
import type {
  CreateTransactionPayload,
  UpdateTransactionChanges,
} from '../client/draft'
import type { TransactionDto, TransactionKind } from '../schema'
import {
  createTransaction,
  softDeleteTransaction,
  updateTransaction,
} from '../server/functions'
import {
  TransactionDialog,
  type TransactionDialogHandle,
} from './transaction-dialog'
import { TransactionDetailDialog } from './transaction-detail-dialog'
import { TransactionList } from './transaction-list'
import { TransactionsEmptyState } from './transactions-empty-state'

const KIND_TABS = [
  { value: undefined, label: 'All' },
  { value: 'expense' as const, label: 'Expense' },
  { value: 'income' as const, label: 'Income' },
]

interface TransactionsPageProps {
  userId: string
  /** Server-provided today (route loader) — month anchor and date default. */
  today: string
  /** The month being viewed (URL default applied by the route). */
  month: string
  /** The kind filter from the URL; undefined = all. */
  kind?: TransactionKind
  /**
   * Deep-link category pre-filter (insight cards land here pre-filtered);
   * undefined = every category. The route clears it on local navigation so
   * a card's category never silently outlives the month it explained.
   */
  categoryId?: string
  onMonthChange: (month: string) => void
  onKindChange: (kind: TransactionKind | undefined) => void
  /** Router links supplied by the route (features stay router-free). */
  trashSlot?: ReactNode
  /** AC5.9 "Make recurring" — the route navigates to /recurring?draft=. */
  onMakeRecurring?: (transaction: TransactionDto) => void
}

/**
 * The transactions page (AC3.2, AC3.7, AC3.8, AC4.1–AC4.5): URL-driven month
 * and kind filters, day-grouped list, quick-add dialog, detail + history.
 */
export function TransactionsPage({
  userId,
  today,
  month,
  kind,
  categoryId,
  onMonthChange,
  onKindChange,
  trashSlot,
  onMakeRecurring,
}: TransactionsPageProps) {
  const client = useQueryClient()
  const style = useDateFormat()
  const dialog = useRef<TransactionDialogHandle>(null)
  // Mirrors the dialog's open state (the dialog reports transitions) so the
  // `n` hotkey stands down while it is up and the pickers load on demand.
  const [dialogOpen, setDialogOpen] = useState(false)
  const [detailTransaction, setDetailTransaction] =
    useState<TransactionDto | null>(null)
  const [flashMessage, flash] = useFlash()

  const query = useInfiniteQuery(
    transactionsQuery(userId, { month, kind, categoryId, pageSize: 50 }),
  )
  // Both kinds' active categories for the add/edit dialog's picker. One tiny
  // request each, only while the dialog is open; the dialog itself stays a
  // pure view (it is also rendered in browser-mode tests without a server).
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
  const categories = {
    expense: categoryQueries[0].data ?? [],
    income: categoryQueries[1].data ?? [],
  }
  const categoriesPending = categoryQueries.some((entry) => entry.isPending)
  const categoriesError = categoryQueries.find((entry) => entry.isError)?.error
    .message
  const items = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  )
  // Quick-add heuristics (recent categories, tag type-ahead) read the cache
  // only — no extra fetching. Recomputed whenever any page lands.
  const recentTransactions = useMemo(
    () => collectRecentTransactions(client, userId),
    [client, userId, query.data],
  )
  const suggestions = useMemo(
    () => collectTagSuggestions(recentTransactions),
    [recentTransactions],
  )

  const refresh = () => invalidateTransactions(client, userId)
  const create = useMutation({
    mutationFn: (value: CreateTransactionPayload) =>
      createTransaction({ data: value }),
    onSuccess: async (created) => {
      await refresh()
      flash(
        `Added ${formatMoney(created.amountMinor, created.currency)} on ${formatDay(created.date, style)}.`,
      )
    },
  })
  const update = useMutation({
    mutationFn: ({
      id: transactionId,
      changes,
    }: {
      id: string
      changes: UpdateTransactionChanges
    }) => updateTransaction({ data: { ...changes, id: transactionId } }),
    onSuccess: async () => {
      await refresh()
      flash('Transaction updated.')
    },
  })
  const softDelete = useMutation({
    mutationFn: (transactionId: string) =>
      softDeleteTransaction({ data: { id: transactionId } }),
    onSuccess: async () => {
      await refresh()
      flash('Moved to Trash.')
    },
  })

  // The `n` shortcut (AC4.1) opens quick-add from reading focus only, and
  // never while a dialog is already up. The imperative open keeps showModal
  // inside this keydown task (required for the dialog's radio clicks).
  useHotkey(
    'n',
    () => dialog.current?.openCreate(),
    !dialogOpen && detailTransaction === null,
  )

  const openCreate = () => dialog.current?.openCreate()

  return (
    <>
      <PageHeader
        title="Transactions"
        description="Every expense and income, in one list."
        actions={
          <>
            {trashSlot}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              aria-haspopup="dialog"
              onClick={openCreate}
            >
              <Plus aria-hidden="true" className="size-4" />
              Add transaction
            </button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <MonthNav
          month={month}
          currentMonth={monthOf(today)}
          onChange={onMonthChange}
        />
        <div
          role="tablist"
          aria-label="Transaction type filter"
          className="tabs tabs-box tabs-sm w-fit"
        >
          {KIND_TABS.map((tab) => {
            const selected = kind === tab.value
            return (
              <button
                key={tab.label}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={`tab ${selected ? 'tab-active' : ''}`}
                onClick={() => onKindChange(tab.value)}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      </div>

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
          <span className="sr-only">Loading transactions…</span>
          <SkeletonList rows={6} />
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
        <TransactionsEmptyState
          kind={kind}
          month={month}
          onAdd={(filtered) =>
            dialog.current?.openCreate(
              filtered ? { kind: filtered } : undefined,
            )
          }
        />
      )}

      {items.length > 0 && (
        <>
          <TransactionList
            items={items}
            today={today}
            onOpen={setDetailTransaction}
          />
          <div className="mt-4">
            {query.hasNextPage && (
              <button
                type="button"
                className="btn btn-outline btn-sm w-full"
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
            {!query.hasNextPage && items.length > 10 && (
              <p className="text-center text-xs text-base-content/60">
                End of {month} — try another month for more.
              </p>
            )}
          </div>
        </>
      )}

      {/* Floating quick-add button, mobile only (AC4.1). Sits above the tab bar. */}
      <button
        type="button"
        aria-label="Add transaction (shortcut: N)"
        aria-haspopup="dialog"
        className="btn btn-circle btn-lg btn-primary fixed right-4 bottom-20 z-30 shadow-lg md:hidden"
        onClick={openCreate}
      >
        <Plus aria-hidden="true" className="size-6" />
      </button>

      <TransactionDialog
        ref={dialog}
        today={today}
        onOpenChange={setDialogOpen}
        categories={categories}
        categoriesPending={categoriesPending}
        categoriesError={categoriesError}
        onCategoriesRetry={() => {
          for (const entry of categoryQueries) void entry.refetch()
        }}
        recentTransactions={recentTransactions}
        tagSuggestions={suggestions}
        onCreate={async (value) => {
          await create.mutateAsync(value)
        }}
        onUpdate={async (transactionId, changes) => {
          await update.mutateAsync({ id: transactionId, changes })
          setDetailTransaction(null)
        }}
      />

      {detailTransaction && (
        <TransactionDetailDialog
          userId={userId}
          open
          transaction={detailTransaction}
          onOpenChange={(open) => {
            if (!open) setDetailTransaction(null)
          }}
          onEdit={(target) => dialog.current?.openEdit(target)}
          onMakeRecurring={onMakeRecurring}
          onDelete={async () => {
            try {
              await softDelete.mutateAsync(detailTransaction.id)
            } catch {
              return 'Could not move the transaction to Trash. Try again.'
            }
          }}
          onDeleted={() => setDetailTransaction(null)}
        />
      )}
    </>
  )
}
