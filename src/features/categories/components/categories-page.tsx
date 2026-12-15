import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowDown, ArrowLeft, ArrowUp, Tag } from 'lucide-react'
import { useId, useRef } from 'react'

import { TooltipButton } from '../../../components/tooltip-button'
import { ConfirmDialog } from '../../../components/confirm-dialog'
import { EmptyState } from '../../../components/empty-state'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import { getCategoryIcon } from '../client/appearance'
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
        className="tabs tabs-box mb-4 w-fit"
      >
        {kinds.map((item) => (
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
            className={`tab ${kind === item ? 'tab-active' : ''}`}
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
            {kindLabel[item]}
          </button>
        ))}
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
  const refresh = () => invalidateCategories(client, userId)
  const save = useMutation({
    mutationFn: async ({
      value,
      categoryId,
    }: {
      value: CreateCategoryInput | Partial<CreateCategoryInput>
      categoryId?: string
    }) => {
      if (categoryId) {
        const { name, icon, color, isFixed } = value
        await updateCategory({
          data: { id: categoryId, name, icon, color, isFixed },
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CategoryDialog
          kind={kind}
          disabled={busy}
          onSave={(value) => save.mutateAsync({ value })}
        />
      </div>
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
              className="space-y-2"
              aria-labelledby={sectionId}
            >
              <h2 id={sectionId} className="text-lg font-semibold">
                {archived ? 'Archived' : 'Active'}
              </h2>
              {group.length === 0 ? (
                <EmptyState
                  icon={Tag}
                  title={`No ${archived ? 'archived' : 'active'} ${kind} categories`}
                  body={
                    archived
                      ? 'Categories you archive appear here and can be restored.'
                      : 'Add a category to organize your activity, or restore one from the archive.'
                  }
                />
              ) : (
                <ul className="space-y-2">
                  {group.map((category, index) => (
                    <CategoryCard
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

interface CategoryCardProps {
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

function CategoryCard({
  category,
  busy,
  onSave,
  onToggleArchive,
  onDelete,
  onDeleted,
  onMoveUp,
  onMoveDown,
}: CategoryCardProps) {
  const appearance = getCategoryIcon(category.icon)
  const Icon = appearance?.Icon ?? Tag
  const archiveLabel = category.isArchived ? 'Restore' : 'Archive'
  const nameId = useId()

  return (
    <li>
      <article
        aria-labelledby={nameId}
        className="card gap-2 border border-base-300 bg-base-100 p-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="relative grid size-10 shrink-0 place-items-center rounded-full bg-base-200 text-base-content">
            <Icon aria-hidden="true" className="size-5" />
            <span
              aria-hidden="true"
              style={{ backgroundColor: category.color }}
              className="absolute right-0 bottom-0 size-3 rounded-full ring-2 ring-base-100"
            />
            <span className="sr-only">
              Icon: {appearance?.label ?? category.icon}; color:{' '}
              {category.color}
            </span>
          </div>
          <div className="min-w-0">
            <h3 id={nameId} className="font-medium wrap-anywhere">
              {category.name}
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-base-content/70">
              {category.kind === 'expense' && (
                <span className="badge badge-xs badge-outline">
                  {category.isFixed ? 'Fixed' : 'Variable'}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <TooltipButton
            type="button"
            className="btn btn-square btn-ghost btn-sm aria-disabled:opacity-40"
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
            className="btn btn-square btn-ghost btn-sm aria-disabled:opacity-40"
            aria-label={`Move ${category.name} down`}
            aria-disabled={busy || !onMoveDown}
            onClick={() => {
              if (!busy) onMoveDown?.()
            }}
          >
            <ArrowDown aria-hidden="true" className="size-4" />
          </TooltipButton>
          <CategoryDialog
            kind={category.kind}
            category={category}
            onSave={onSave}
            disabled={busy}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`${archiveLabel} ${category.name}`}
            aria-disabled={busy}
            onClick={(event) => {
              if (!busy) onToggleArchive(event.currentTarget)
            }}
          >
            {archiveLabel}
          </button>
          <ConfirmDialog
            trigger={
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={`Delete ${category.name}`}
                aria-disabled={busy}
                className="btn btn-ghost btn-sm text-error"
              >
                Delete
              </button>
            }
            title="Delete category"
            body={`Permanently delete “${category.name}”? To hide it from pickers without deleting it, archive it instead.`}
            confirmLabel="Delete category"
            destructive
            onConfirm={onDelete}
            onConfirmed={onDeleted}
          />
        </div>
      </article>
    </li>
  )
}
