import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { CalendarDays, Download, Plus, Undo2, X } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { TooltipButton } from '../../../components/tooltip-button'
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
import {
  activeFilterCount,
  hasSearchFilters,
  mergeFilters,
  transactionsCsvHref,
} from '../client/filters'
import {
  recentSpendingQuery,
  invalidateTransactions,
  transactionsQuery,
} from '../client/queries'
import type {
  CreateTransactionPayload,
  UpdateTransactionChanges,
} from '../client/draft'
import type { ListQuery, TransactionDto, TransactionKind } from '../schema'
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
import { TransactionFilterBar } from './transaction-filter-bar'
import { paymentCardsQueryOptions } from '../../payment-cards/client/queries'
import { ActiveFilterChips } from './active-filter-chips'

const KIND_TABS = [
  { value: undefined, label: 'All' },
  { value: 'transfer' as const, label: 'Repayments' },
  { value: 'expense' as const, label: 'Expense' },
  { value: 'income' as const, label: 'Income' },
]

interface TransactionsPageProps {
  userId: string
  /** Server-provided today (route loader) — month anchor and date default. */
  today: string
  /** The month being viewed (URL default applied by the route). */
  month: string
  /**
   * The complete URL-derived filters (the route resolves month XOR range).
   * The list query, the chip row and the export link all read this one
   * object, so the download always matches what is on screen.
   */
  filters: ListQuery
  onMonthChange: (month: string) => void
  onKindChange: (kind: TransactionKind | undefined) => void
  /** Applies one filter change; the route writes the URL. */
  onFiltersChange: (next: ListQuery) => void
  /** AC12.2 — strips every filter back to the bare month view. */
  onClearFilters: () => void
  /** Router links supplied by the route (features stay router-free). */
  trashSlot?: ReactNode
  /** AC5.9 "Make recurring" — the route navigates to /recurring?draft=. */
  onMakeRecurring?: (transaction: TransactionDto) => void
}

/**
 * The transactions page (AC3.2, AC3.7, AC3.8, AC4.1–AC4.5, AC12.1–AC12.3):
 * URL-driven filters (month nav or custom range, kind tabs, the filter bar
 * with its active-filter chips), day-grouped list, quick-add dialog, detail
 * + history, and an export link carrying the current filters (AC13.3).
 */
export function TransactionsPage({
  userId,
  today,
  month,
  filters,
  onMonthChange,
  onKindChange,
  onFiltersChange,
  onClearFilters,
  trashSlot,
  onMakeRecurring,
}: TransactionsPageProps) {
  const client = useQueryClient()
  const style = useDateFormat()
  const cardQuery = useInfiniteQuery(paymentCardsQueryOptions(userId))
  const cardEntryEnabled = cardQuery.data?.pages[0]?.entryEnabled ?? false
  const cards = cardQuery.data?.pages.flatMap((page) => page.items) ?? []
  const kind = filters.kind
  const dialog = useRef<TransactionDialogHandle>(null)
  // Mirrors the dialog's open state (the dialog reports transitions) so the
  // `n` hotkey stands down while it is up and the pickers load on demand.
  const [dialogOpen, setDialogOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [detailTransaction, setDetailTransaction] =
    useState<TransactionDto | null>(null)
  const [flashMessage, flash] = useFlash(8000)
  const [undoId, setUndoId] = useState<string>()
  const spending = useQuery(recentSpendingQuery(userId, today))

  const query = useInfiniteQuery(
    transactionsQuery(userId, { ...filters, pageSize: 50 }),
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

  // The filter bar's category multi-select and the chips' category names.
  // Archived rows are included: filtering by an old category is legitimate,
  // and the deep-link chip must be able to NAME its category (BACKLOG #38).
  const filtersNeeded = filtersOpen || hasSearchFilters(filters)
  const filterCategoryQueries = useQueries({
    queries: [
      {
        ...categoriesQuery(userId, { kind: 'expense', includeArchived: true }),
        enabled: filtersNeeded,
      },
      {
        ...categoriesQuery(userId, { kind: 'income', includeArchived: true }),
        enabled: filtersNeeded,
      },
    ],
  })
  const filterCategories = {
    expense: filterCategoryQueries[0].data ?? [],
    income: filterCategoryQueries[1].data ?? [],
  }
  const filterCategoriesPending = filterCategoryQueries.some(
    (entry) => entry.isPending && entry.fetchStatus !== 'idle',
  )
  const filterCategoriesError = filterCategoryQueries.find(
    (entry) => entry.isError,
  )?.error.message
  const categoryName = useCallback(
    (id: string) =>
      [...filterCategories.expense, ...filterCategories.income].find(
        (category) => category.id === id,
      )?.name,
    [filterCategories],
  )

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

  const applyFilters = useCallback(
    (change: Partial<ListQuery>) =>
      onFiltersChange(mergeFilters(filters, change)),
    [filters, onFiltersChange],
  )

  const refresh = () => invalidateTransactions(client, userId)
  const create = useMutation({
    mutationFn: (value: CreateTransactionPayload) =>
      createTransaction({ data: value }),
    onSuccess: async (created) => {
      await refresh()
      setUndoId(created.id)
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
      setUndoId(undefined)
      flash('Transaction updated.')
    },
  })
  const softDelete = useMutation({
    mutationFn: (transactionId: string) =>
      softDeleteTransaction({ data: { id: transactionId } }),
    onSuccess: async () => {
      await refresh()
      setUndoId(undefined)
      flash('Moved to Trash.')
    },
  })

  // The `n` shortcut (AC4.1) opens quick-add from reading focus only, and
  // never while a dialog is already up. The imperative open keeps showModal
  // inside this keydown task (required for the dialog's radio clicks).
  useHotkey(
    'n',
    () => dialog.current?.openCreate({ kind }),
    !dialogOpen && detailTransaction === null,
  )

  const openCreate = () => dialog.current?.openCreate({ kind })

  const activeCount = activeFilterCount(filters)
  const rangeLabel =
    filters.from !== undefined && filters.to !== undefined
      ? `${formatDay(filters.from, style)} – ${formatDay(filters.to, style)}`
      : filters.from !== undefined
        ? `From ${formatDay(filters.from, style)}`
        : `Until ${formatDay(filters.to ?? '', style)}`

  return (
    <>
      <PageHeader
        title="Transactions"
        description="Review spending and income across your categories."
        actions={
          <>
            {trashSlot}
            {cardEntryEnabled && cards.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-haspopup="dialog"
                onClick={() => dialog.current?.openCreate({ kind: 'transfer' })}
              >
                Pay card
              </button>
            )}
            <a
              className="btn btn-ghost btn-sm"
              href={transactionsCsvHref(filters)}
              // A plain link (AC13.3): the browser's own download UX, and
              // the filter params stay visible and shareable in the URL.
              download="transactions.csv"
            >
              <Download aria-hidden="true" className="size-4" />
              Export CSV
            </a>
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

      <section aria-label="Recent spending" className="spending-strip mb-6">
        {spending.isError ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void spending.refetch()}
          >
            Couldn’t load spending. Retry
          </button>
        ) : (
          <dl className="grid grid-cols-2 divide-x divide-current/20">
            {(
              [
                ['today', 'Spent today'],
                ['lastSevenDays', 'Last 7 days'],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="min-w-0 px-4 sm:px-6">
                <dt className="text-xs font-medium opacity-85 sm:text-sm">
                  {label}
                </dt>
                <dd className="mt-1 text-xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere] sm:text-3xl">
                  {spending.data
                    ? formatMoney(spending.data[key], spending.data.currency)
                    : '…'}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p className="mt-3 px-4 text-xs opacity-80 sm:px-6">
          All recorded expenses, regardless of filters
        </p>
      </section>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        {/* A custom range and the month nav are mutually exclusive (the
            schema's month-XOR-range rule) — the range summary replaces the
            nav and dismisses back to the month view. */}
        {filters.from !== undefined || filters.to !== undefined ? (
          <div
            role="group"
            aria-label="Date range filter"
            className="flex items-center gap-1 text-sm"
          >
            <CalendarDays
              aria-hidden="true"
              className="size-4 text-base-content/60"
            />
            <span className="tabular-nums">{rangeLabel}</span>
            <TooltipButton
              type="button"
              className="btn btn-square btn-sm btn-ghost"
              aria-label="Clear the date range and return to months"
              onClick={() => applyFilters({ from: undefined, to: undefined })}
            >
              <X aria-hidden="true" className="size-4" />
            </TooltipButton>
          </div>
        ) : (
          <MonthNav
            month={month}
            currentMonth={monthOf(today)}
            onChange={onMonthChange}
          />
        )}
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

      <div className="mb-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            Payment method
            <select
              className="select select-sm w-auto"
              value={filters.cardId ?? filters.paymentMethod ?? ''}
              onChange={(event) => {
                const value = event.target.value
                applyFilters(
                  value === 'unknown' ||
                    value === 'cash_bank' ||
                    value === 'card' ||
                    value === ''
                    ? { cardId: undefined, paymentMethod: value || undefined }
                    : { paymentMethod: undefined, cardId: value },
                )
              }}
            >
              <option value="">All methods</option>
              <option value="cash_bank">Cash &amp; Bank</option>
              <option value="card">Card purchases</option>
              <option value="unknown">Unassigned expenses</option>
              {cards.map((card) => (
                <option key={card.id} value={card.id}>
                  {card.name}
                </option>
              ))}
            </select>
          </label>
          {cardQuery.hasNextPage && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void cardQuery.fetchNextPage()}
            >
              Load more cards
            </button>
          )}
        </div>
        <TransactionFilterBar
          filters={filters}
          today={today}
          open={filtersOpen}
          onOpenChange={setFiltersOpen}
          activeCount={activeCount}
          hasActiveFilters={activeCount > 0}
          tagSuggestions={suggestions}
          categories={filterCategories}
          categoriesPending={filterCategoriesPending}
          categoriesError={filterCategoriesError}
          onCategoriesRetry={() => {
            for (const entry of filterCategoryQueries) void entry.refetch()
          }}
          onChange={applyFilters}
          onClear={onClearFilters}
        />
        <ActiveFilterChips
          filters={filters}
          categoryName={categoryName}
          onChange={onFiltersChange}
        />
      </div>

      {flashMessage && (
        <div className="fixed bottom-24 left-1/2 z-40 flex w-max max-w-[calc(100dvw-2rem)] -translate-x-1/2 items-center gap-3 rounded-box bg-base-content px-4 py-3 text-sm text-base-100 shadow-lg md:bottom-10">
          <span role="status">{flashMessage}</span>
          {undoId && (
            <button
              type="button"
              disabled={softDelete.isPending}
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-field bg-base-100 px-3 font-semibold text-base-content hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-100 disabled:opacity-70"
              onClick={() =>
                softDelete.mutate(undoId, {
                  onError: () => flash('Could not undo. Try again.'),
                })
              }
            >
              <Undo2 aria-hidden="true" className="size-4" /> Undo
            </button>
          )}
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
          filtered={hasSearchFilters(filters)}
          onAdd={(filteredKind) =>
            dialog.current?.openCreate(
              filteredKind ? { kind: filteredKind } : undefined,
            )
          }
          onClearFilters={onClearFilters}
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

      {/* Floating quick-add button, mobile only (AC4.1). Floats beside the theme menu so it never obscures amounts. */}
      <TooltipButton
        type="button"
        aria-label="Add transaction (shortcut: N)"
        aria-haspopup="dialog"
        className="btn btn-circle btn-primary fixed right-16 top-1.5 z-30 shadow-sm md:hidden"
        onClick={openCreate}
      >
        <Plus aria-hidden="true" className="size-6" />
      </TooltipButton>

      <TransactionDialog
        ref={dialog}
        userId={userId}
        today={today}
        cards={cards}
        cardEntryEnabled={cardEntryEnabled}
        onMoreCards={
          cardQuery.hasNextPage
            ? () => void cardQuery.fetchNextPage()
            : undefined
        }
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
          onMakeRecurring={
            detailTransaction.kind === 'transfer' ||
            detailTransaction.isRefund ||
            (detailTransaction.cardId && !cardEntryEnabled)
              ? undefined
              : onMakeRecurring
          }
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
