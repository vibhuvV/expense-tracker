import { invalidateHealthScore } from '../../health-score/client/keys'
import { investmentReviewKey } from '../../investments/client/keys'
import { InvestmentBadge } from '../../../components/investment-badge'
import {
  recurringKeys,
  upcomingKeys,
  calendarKeys,
  calendarDayKeys,
} from '../../recurring/client/keys'
import { budgetsKeys } from '../../budgets/client/keys'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowDownLeft,
  ArrowUpRight,
  Tag,
  Trash2,
} from 'lucide-react'
import { useId, useRef } from 'react'

import { TooltipButton } from '../../../components/tooltip-button'
import { ConfirmDialog } from '../../../components/confirm-dialog'
import { EmptyState } from '../../../components/empty-state'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import { CategorySymbol } from './category-symbol'
import { insightsKeys } from '../../insights/client/keys'
import { categoriesQuery, invalidateCategories } from '../client/queries'
import { readCategoryError } from '../client/request-error'
import type { CategoryDto, CategoryKind, CreateCategoryInput } from '../schema'
import {
  archiveCategory,
  createCategory,
  deleteCategory,
  reorderCategories,
  unarchiveCategory,
  updateCategory,
} from '../server/functions'
import { CategoryDialog } from './category-dialog'

const kinds = ['expense', 'income'] as const
const kindIcon = { expense: ArrowUpRight, income: ArrowDownLeft }
const kindLabel = { expense: 'Expenses', income: 'Income' }

interface CategoriesPageProps {
  userId: string
  kind: CategoryKind
  onKindChange: (kind: CategoryKind) => void
}

export function CategoriesPage({
  userId,
  kind,
  onKindChange,
}: CategoriesPageProps) {
  const id = useId()
  const tabs = useRef<Record<CategoryKind, HTMLButtonElement | null>>({
    expense: null,
    income: null,
  })

  return (
    <>
      {/* This page is reached from Settings (settings_.categories route);
          a quiet back link above the header keeps the way back visible. */}
      <Link
        to="/settings"
        className="mb-2 inline-flex w-fit items-center gap-1 text-sm text-base-content/60 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to settings
      </Link>
      <PageHeader
        title="Categories"
        description="Organize your expenses and income."
      />
      <div
        role="tablist"
        aria-label="Category kind"
        className="tabs tabs-box mb-5 w-full sm:w-fit"
      >
        {kinds.map((item) => {
          const Icon = kindIcon[item]
          return (
            <button
              key={item}
              ref={(element) => {
                tabs.current[item] = element
              }}
              id={`${id}-${item}-tab`}
              type="button"
              role="tab"
              aria-selected={kind === item}
              aria-controls={`${id}-${item}-panel`}
              tabIndex={kind === item ? 0 : -1}
              className={`tab flex-auto gap-2 font-medium ${kind === item ? 'tab-active text-primary' : 'text-base-content/70'}`}
              onClick={() => onKindChange(item)}
              onKeyDown={(event) => {
                const next =
                  event.key === 'Home'
                    ? 'expense'
                    : event.key === 'End'
                      ? 'income'
                      : event.key === 'ArrowLeft' || event.key === 'ArrowRight'
                        ? item === 'expense'
                          ? 'income'
                          : 'expense'
                        : null
                if (!next) return
                event.preventDefault()
                tabs.current[next]?.focus()
                onKindChange(next)
              }}
            >
              <Icon aria-hidden="true" className="size-4" />
              {kindLabel[item]}
            </button>
          )
        })}
      </div>
      {kinds.map((item) => (
        <section
          key={item}
          id={`${id}-${item}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-${item}-tab`}
          hidden={kind !== item}
        >
          {kind === item && (
            <CategoryLists
              userId={userId}
              kind={item}
              focusTab={() => tabs.current[item]?.focus()}
            />
          )}
        </section>
      ))}
    </>
  )
}

type ListAction =
  | { type: 'archive' | 'restore'; id: string; trigger: HTMLButtonElement }
  | {
      type: 'reorder'
      ids: string[]
      expectedIds: string[]
      name: string
    }

function CategoryLists({
  userId,
  kind,
  focusTab,
}: Pick<CategoriesPageProps, 'userId' | 'kind'> & { focusTab: () => void }) {
  const id = useId()
  const client = useQueryClient()
  const query = useQuery(
    categoriesQuery(userId, { kind, includeArchived: true }),
  )
  const refresh = () =>
    Promise.all([
      invalidateCategories(client, userId),
      client.invalidateQueries({ queryKey: investmentReviewKey(userId) }),
      invalidateHealthScore(client, userId),
      client.invalidateQueries({ queryKey: insightsKeys.root(userId) }),
      client.invalidateQueries({ queryKey: recurringKeys.root(userId) }),
      client.invalidateQueries({ queryKey: upcomingKeys.root(userId) }),
      client.invalidateQueries({ queryKey: calendarKeys.root(userId) }),
      client.invalidateQueries({ queryKey: calendarDayKeys.root(userId) }),
      client.invalidateQueries({ queryKey: budgetsKeys.root(userId) }),
    ])
  const save = useMutation({
    mutationFn: async ({
      value,
      categoryId,
    }: {
      value: CreateCategoryInput | Partial<CreateCategoryInput>
      categoryId?: string
    }) => {
      if (categoryId) {
        const { name, icon, color, isFixed, isInvestment } = value
        await updateCategory({
          data: { id: categoryId, name, icon, color, isFixed, isInvestment },
        })
      } else if ('name' in value && value.name !== undefined) {
        await createCategory({ data: value as CreateCategoryInput })
      }
    },
    onSuccess: refresh,
  })
  const remove = useMutation({
    mutationFn: async (categoryId: string) => {
      try {
        await deleteCategory({ data: { id: categoryId } })
      } catch (error) {
        throw new Error(
          (
            await readCategoryError(
              error,
              'Could not delete the category. Try again.',
            )
          ).message,
        )
      }
    },
  })
  const changeList = useMutation({
    mutationFn: async (action: ListAction) => {
      try {
        if (action.type === 'reorder') {
          const { ids, expectedIds } = action
          await reorderCategories({
            data: { kind, ids, expectedIds },
          })
          return `Moved ${action.name}.`
        }
        const fn =
          action.type === 'archive' ? archiveCategory : unarchiveCategory
        const result = await fn({ data: { id: action.id } })
        return `${action.type === 'archive' ? 'Archived' : 'Restored'} ${result.name}.`
      } catch (error) {
        throw new Error(
          (
            await readCategoryError(
              error,
              'Could not change the category list. Try again.',
            )
          ).message,
        )
      }
    },
    onSuccess: async (_message, action) => {
      // Archive/restore moves the trigger to another section, unmounting it.
      if (
        action.type !== 'reorder' &&
        document.activeElement === action.trigger
      )
        focusTab()
      await refresh()
    },
  })
  const busy = save.isPending || remove.isPending || changeList.isPending
  const categories = query.data

  function move(category: CategoryDto, neighbor: CategoryDto) {
    if (busy || !categories) return
    // Swap neighbors within their visible group, keeping all other positions.
    // The backend requires the entire kind's order, including archived IDs,
    // plus the order it expects (concurrency guard against another tab).
    const ids = categories.map((row) =>
      row.id === category.id
        ? neighbor.id
        : row.id === neighbor.id
          ? category.id
          : row.id,
    )
    changeList.mutate({
      type: 'reorder',
      ids,
      expectedIds: categories.map((row) => row.id),
      name: category.name,
    })
  }

  return (
    <div className="space-y-5">
      {query.isPending && (
        <div role="status">
          <span className="sr-only">Loading categories…</span>
          <SkeletonList />
        </div>
      )}
      {(query.isError || changeList.isError) && (
        <div className="alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">
            {query.error?.message ?? changeList.error?.message}
          </p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetching || busy}
            onClick={() => {
              changeList.reset()
              void query.refetch()
            }}
          >
            {query.isError ? 'Try again' : 'Refresh list'}
          </button>
        </div>
      )}
      <p role="status" className="sr-only">
        {changeList.data}
      </p>
      {categories &&
        [false, true].map((archived) => {
          const group = categories.filter(
            (category) => category.isArchived === archived,
          )
          const sectionId = `${id}-${archived ? 'archived' : 'active'}`
          return (
            <section
              key={sectionId}
              className="@container rounded-box border border-base-300 bg-base-100"
              aria-labelledby={sectionId}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-4 @lg:px-5">
                <div className="flex items-center gap-2">
                  <h2 id={sectionId} className="text-lg font-semibold">
                    {archived ? 'Archived' : 'Active'}
                  </h2>
                  <span className="badge badge-sm border-0 bg-base-200 font-medium text-primary tabular-nums">
                    {group.length}
                  </span>
                </div>
                {!archived && (
                  <CategoryDialog
                    kind={kind}
                    disabled={busy}
                    onSave={(value) => save.mutateAsync({ value })}
                  />
                )}
                {(archived ? group.length > 0 : group.length > 1) && (
                  <p className="w-full text-sm text-base-content/70">
                    {archived
                      ? 'Hidden from pickers. Your transaction history stays intact.'
                      : 'Use the arrows to reorder categories.'}
                  </p>
                )}
              </div>
              {group.length === 0 ? (
                archived ? (
                  <p className="px-4 pb-4 text-sm text-base-content/70 @lg:px-5">
                    No archived {kind} categories. You can restore archived
                    categories here.
                  </p>
                ) : (
                  <div className="px-4 pb-4">
                    <EmptyState
                      icon={Tag}
                      title={`No active ${kind} categories`}
                      body="Add a category or restore one from the archive."
                    />
                  </div>
                )
              ) : (
                <ul className="divide-y divide-base-300/70 border-t border-base-300">
                  {group.map((category, index) => (
                    <CategoryRow
                      key={category.id}
                      category={category}
                      busy={busy}
                      onSave={(value) =>
                        save.mutateAsync({
                          value,
                          categoryId: category.id,
                        })
                      }
                      onToggleArchive={(trigger) =>
                        changeList.mutate({
                          type: archived ? 'restore' : 'archive',
                          id: category.id,
                          trigger,
                        })
                      }
                      onDelete={async () => {
                        try {
                          await remove.mutateAsync(category.id)
                        } catch (error) {
                          return error instanceof Error
                            ? error.message
                            : 'Could not delete the category.'
                        }
                      }}
                      onDeleted={(dialogWasOpen) => {
                        if (dialogWasOpen) focusTab()
                        void refresh()
                      }}
                      onMoveUp={
                        index > 0
                          ? () => move(category, group[index - 1]!)
                          : undefined
                      }
                      onMoveDown={
                        index < group.length - 1
                          ? () => move(category, group[index + 1]!)
                          : undefined
                      }
                    />
                  ))}
                </ul>
              )}
            </section>
          )
        })}
    </div>
  )
}

interface CategoryRowProps {
  category: CategoryDto
  busy: boolean
  onSave: (
    value: CreateCategoryInput | Partial<CreateCategoryInput>,
  ) => Promise<void>
  onToggleArchive: (trigger: HTMLButtonElement) => void
  onDelete: () => Promise<void | string>
  onDeleted: (dialogWasOpen: boolean) => void
  onMoveUp?: () => void
  onMoveDown?: () => void
}

function CategoryRow({
  category,
  busy,
  onSave,
  onToggleArchive,
  onDelete,
  onDeleted,
  onMoveUp,
  onMoveDown,
}: CategoryRowProps) {
  const ArchiveIcon = category.isArchived ? ArchiveRestore : Archive
  const archiveLabel = category.isArchived ? 'Restore' : 'Archive'
  const nameId = useId()

  return (
    <li>
      <article
        aria-labelledby={nameId}
        className="flex flex-col gap-2 rounded-box px-4 py-3 hover:bg-base-200/40 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4 @lg:px-5"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <CategorySymbol icon={category.icon} color={category.color} />
          <h3 id={nameId} className="min-w-0 flex-1 font-medium wrap-anywhere">
            {category.name}
          </h3>
          {category.isInvestment && <InvestmentBadge />}
          {category.kind === 'expense' && (
            <span
              className={`badge badge-sm shrink-0 border-0 ${category.isFixed ? 'bg-primary/10 text-primary' : 'bg-base-200 text-base-content/75'}`}
            >
              {category.isFixed ? 'Fixed' : 'Variable'}
            </span>
          )}
        </div>
        <div className="flex items-center justify-between gap-1 @lg:gap-3">
          <div className="flex items-center gap-1">
            <TooltipButton
              type="button"
              className="btn btn-square btn-ghost size-10 text-base-content/70 aria-disabled:opacity-30 @lg:size-9"
              aria-label={`Move ${category.name} up`}
              aria-disabled={busy || !onMoveUp}
              onClick={() => {
                if (!busy) onMoveUp?.()
              }}
            >
              <ArrowUp aria-hidden="true" className="size-4" />
            </TooltipButton>
            <TooltipButton
              type="button"
              className="btn btn-square btn-ghost size-10 text-base-content/70 aria-disabled:opacity-30 @lg:size-9"
              aria-label={`Move ${category.name} down`}
              aria-disabled={busy || !onMoveDown}
              onClick={() => {
                if (!busy) onMoveDown?.()
              }}
            >
              <ArrowDown aria-hidden="true" className="size-4" />
            </TooltipButton>
          </div>
          <div className="flex items-center gap-1 @lg:border-l @lg:border-base-300 @lg:pl-3">
            <CategoryDialog
              kind={category.kind}
              category={category}
              onSave={onSave}
              disabled={busy}
            />
            <TooltipButton
              type="button"
              className="btn btn-ghost btn-square size-10 @lg:size-9"
              aria-label={`${archiveLabel} ${category.name}`}
              aria-disabled={busy}
              onClick={(event) => {
                if (!busy) onToggleArchive(event.currentTarget)
              }}
            >
              <ArchiveIcon aria-hidden="true" className="size-4" />
            </TooltipButton>
            <ConfirmDialog
              trigger={
                <TooltipButton
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Delete ${category.name}`}
                  aria-disabled={busy}
                  className="btn btn-ghost btn-square size-10 text-base-content/70 hover:bg-error/10 hover:text-error focus-visible:text-error @lg:size-9"
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                </TooltipButton>
              }
              title="Delete category"
              body={`Permanently delete “${category.name}”? To hide it from pickers without deleting it, archive it instead.`}
              confirmLabel="Delete category"
              destructive
              onConfirm={onDelete}
              onConfirmed={onDeleted}
            />
          </div>
        </div>
      </article>
    </li>
  )
}
