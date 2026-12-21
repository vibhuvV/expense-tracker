import { useInvestmentReporting } from '../../../hooks/use-investment-reporting'
import { SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'

import { TooltipButton } from '../../../components/tooltip-button'
import { DatePicker } from '../../../components/date-picker'
import type { CategoryDto } from '../../categories/schema'
import type { ListQuery, TransactionKind } from '../schema'
import { amountFieldError } from '../client/filters'
import { parseTagText } from '../client/draft'
import { parseAmount } from '../../../lib/money'

/**
 * Hard cap shared with the contract (`listQuery.categoryIds/tags` max 10):
 * the checkbox group and the tag composer both stop accepting entries here
 * instead of letting the server reject the whole request.
 */
const MAX_FILTER_ENTRIES = 10

interface TransactionFilterBarProps {
  cards: readonly { id: string; name: string }[]
  onMoreCards?: () => void
  /** The current filters (the URL is the state — this is a pure view). */
  filters: ListQuery
  /** The server-provided "today" (ADR-0006) — anchors the date pickers. */
  today: string
  /** Whether the advanced panel is open (the page owns the state). */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** How many filters "Clear filters" will strip (badge count). */
  activeCount: number
  /** Whether any strippable filter is active (shows the clear button). */
  hasActiveFilters: boolean
  /** Existing tag names for type-ahead (from the transaction cache). */
  tagSuggestions: string[]
  /** The user's categories per kind for the multi-select (page-owned query). */
  categories: Record<Exclude<TransactionKind, 'transfer'>, CategoryDto[]>
  categoriesPending?: boolean
  categoriesError?: string
  onCategoriesRetry?: () => void
  /** Applies one change; the page merges it (month XOR range enforced). */
  onChange: (change: Partial<ListQuery>) => void
  /** AC12.2 — one action back to the bare month view. */
  onClear: () => void
}

/**
 * Both bounds valid and min > max — the schema would reject the request, so
 * the bar blocks the commit and explains instead. Comparison only: parseAmount
 * is the sanctioned parser and the RAW strings still travel to the server
 * untouched (no money math happens client-side).
 */
function crossingBounds(min: string, max: string): boolean {
  if (min.trim() === '' || max.trim() === '') return false
  if (amountFieldError(min) !== null || amountFieldError(max) !== null) {
    return false
  }
  return parseAmount(min) > parseAmount(max)
}

/**
 * The transactions filter bar (AC12.1–AC12.3): a text search (debounced
 * 300 ms — live-filtering feel without a request per keystroke; Enter
 * flushes it immediately), a "Filters" panel with the date range, amount
 * bounds (committed on Enter/blur, validated inline), the category
 * multi-select (≤10), a tag composer with suggestions (AND semantics) and
 * the recurring-only toggle, plus the one-click "Clear filters" reset. Every
 * control writes through `onChange` to the page, which keeps each value in
 * the URL search params.
 */
export function TransactionFilterBar({
  cards,
  onMoreCards,
  filters,
  today,
  open,
  onOpenChange,
  activeCount,
  hasActiveFilters,
  tagSuggestions,
  categories,
  categoriesPending,
  categoriesError,
  onCategoriesRetry,
  onChange,
  onClear,
}: TransactionFilterBarProps) {
  const id = useId()
  const investmentReporting = useInvestmentReporting()
  const panelId = `${id}-panel`

  // The search draft stays local and debounces into the URL (300 ms); it
  // re-syncs whenever the committed value changes from elsewhere (a chip's
  // ×, Clear filters, another device's navigation).
  const [searchDraft, setSearchDraft] = useState(filters.q ?? '')
  useEffect(() => {
    setSearchDraft(filters.q ?? '')
  }, [filters.q])
  useEffect(() => {
    if (searchDraft === (filters.q ?? '')) return
    const timer = window.setTimeout(() => onChange({ q: searchDraft }), 300)
    return () => window.clearTimeout(timer)
  }, [searchDraft, filters.q, onChange])

  // Amount drafts commit on Enter/blur (never per keystroke — a half-typed
  // "1," would bounce the list through error states).
  const [minDraft, setMinDraft] = useState(filters.amountMin ?? '')
  const [maxDraft, setMaxDraft] = useState(filters.amountMax ?? '')
  useEffect(() => {
    setMinDraft(filters.amountMin ?? '')
  }, [filters.amountMin])
  useEffect(() => {
    setMaxDraft(filters.amountMax ?? '')
  }, [filters.amountMax])
  const minError = amountFieldError(minDraft)
  const maxError = amountFieldError(maxDraft)
  const crossed = crossingBounds(minDraft, maxDraft)
  const minShownError =
    minError ??
    (crossed ? 'The minimum amount must be at most the maximum.' : null)
  const maxShownError =
    maxError ??
    (crossed ? 'The maximum amount must be at least the minimum.' : null)
  const commitMin = () => {
    if (minShownError !== null) return
    const next = minDraft.trim()
    if (next === (filters.amountMin ?? '')) return
    onChange({ amountMin: next === '' ? undefined : next })
  }
  const commitMax = () => {
    if (maxShownError !== null) return
    const next = maxDraft.trim()
    if (next === (filters.amountMax ?? '')) return
    onChange({ amountMax: next === '' ? undefined : next })
  }

  const toggleCategory = (categoryId: string) => {
    // A deep-linked singular filter is unticked directly where it lives.
    if (categoryId === filters.categoryId) {
      onChange({ categoryId: undefined })
      return
    }
    const current = filters.categoryIds ?? []
    const next = current.includes(categoryId)
      ? current.filter((other) => other !== categoryId)
      : [...current, categoryId]
    onChange({ categoryIds: next.length > 0 ? next : undefined })
  }

  const selectedCategoryCount =
    (filters.categoryIds?.length ?? 0) +
    (filters.categoryId !== undefined ? 1 : 0)
  const atCategoryCap = selectedCategoryCount >= MAX_FILTER_ENTRIES

  const [tagDraft, setTagDraft] = useState('')
  const tagsAtCap = (filters.tags?.length ?? 0) >= MAX_FILTER_ENTRIES
  const commitTag = () => {
    const candidates = parseTagText(tagDraft)
    if (candidates.length === 0) return
    const merged = [...(filters.tags ?? []), ...candidates].slice(
      0,
      MAX_FILTER_ENTRIES,
    )
    setTagDraft('')
    onChange({ tags: merged.length > 0 ? merged : undefined })
  }
  const tagSuggestionsLeft = tagSuggestions.filter(
    (tag) =>
      !(filters.tags ?? []).some(
        (chosen) => chosen.toLowerCase() === tag.toLowerCase(),
      ),
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 grow basis-48">
          <label
            htmlFor={`${id}-search`}
            className="mb-1 block text-xs font-medium text-base-content/70"
          >
            Search
          </label>
          <input
            id={`${id}-search`}
            type="search"
            className="input input-sm w-full"
            placeholder="Notes, tags or category…"
            maxLength={100}
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onChange({ q: searchDraft })
            }}
          />
        </div>
        <div className="min-w-0 grow basis-44 sm:grow-0 sm:basis-48">
          <label
            htmlFor={`${id}-payment`}
            className="mb-1 block text-xs font-medium text-base-content/70"
          >
            Payment method
          </label>
          <select
            id={`${id}-payment`}
            className="select select-sm w-full truncate"
            value={filters.cardId ?? filters.paymentMethod ?? ''}
            onChange={(event) => {
              const value = event.target.value
              onChange(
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
            {filters.cardId &&
              !cards.some((card) => card.id === filters.cardId) && (
                <option value={filters.cardId}>Selected card</option>
              )}
            {cards.map((card) => (
              <option key={card.id} value={card.id}>
                {card.name}
              </option>
            ))}
          </select>
        </div>
        {(investmentReporting || filters.reportingClassification) && (
          <label className="min-w-0 grow basis-36 sm:grow-0 sm:basis-44">
            <span className="mb-1 block text-xs font-medium text-base-content/70">
              Reporting
            </span>
            <select
              className="select select-sm w-full"
              value={filters.reportingClassification ?? ''}
              onChange={(event) => {
                const value = event.target.value
                onChange(
                  value === 'investment' || value === 'spending'
                    ? {
                        reportingClassification: value,
                        kind:
                          filters.kind === 'expense' ? 'expense' : undefined,
                      }
                    : { reportingClassification: undefined },
                )
              }}
            >
              <option value="">All</option>
              <option value="spending">Spending</option>
              <option value="investment">Investment</option>
            </select>
          </label>
        )}
        {onMoreCards && (
          <button
            type="button"
            className="btn btn-ghost btn-sm text-primary"
            onClick={onMoreCards}
          >
            Load more cards
          </button>
        )}
        <button
          type="button"
          className="btn btn-outline btn-sm"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => onOpenChange(!open)}
        >
          <SlidersHorizontal aria-hidden="true" className="size-4" />
          Filters
          {activeCount > 0 && (
            <span className="badge badge-primary badge-sm">{activeCount}</span>
          )}
        </button>
        {hasActiveFilters && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClear}
          >
            <X aria-hidden="true" className="size-4" />
            Clear filters
          </button>
        )}
      </div>

      {open && (
        <div
          id={panelId}
          className="space-y-5 rounded-box border border-base-300 bg-base-100 p-4"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <DatePicker
              id={`${id}-from`}
              label="From date"
              value={filters.from ?? ''}
              onChange={(iso) => onChange({ from: iso })}
              today={today}
              max={filters.to}
            />
            <DatePicker
              id={`${id}-to`}
              label="To date"
              value={filters.to ?? ''}
              onChange={(iso) => onChange({ to: iso })}
              today={today}
              min={filters.from}
            />
            <p className="text-xs text-base-content/60 sm:col-span-2">
              A custom range replaces the month filter — both bounds are
              included.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor={`${id}-amount-min`}
                className="block text-sm font-medium"
              >
                Min amount
              </label>
              <input
                id={`${id}-amount-min`}
                type="text"
                inputMode="decimal"
                className={`input w-full ${minShownError !== null ? 'input-error' : ''}`}
                placeholder="0.00"
                autoComplete="off"
                value={minDraft}
                aria-invalid={minShownError !== null}
                onChange={(event) => setMinDraft(event.target.value)}
                onBlur={() => commitMin()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitMin()
                }}
              />
              {minShownError !== null && (
                <p role="alert" className="text-sm text-error">
                  {minShownError}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <label
                htmlFor={`${id}-amount-max`}
                className="block text-sm font-medium"
              >
                Max amount
              </label>
              <input
                id={`${id}-amount-max`}
                type="text"
                inputMode="decimal"
                className={`input w-full ${maxShownError !== null ? 'input-error' : ''}`}
                placeholder="Any"
                autoComplete="off"
                value={maxDraft}
                aria-invalid={maxShownError !== null}
                onChange={(event) => setMaxDraft(event.target.value)}
                onBlur={() => commitMax()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitMax()
                }}
              />
              {maxShownError !== null && (
                <p role="alert" className="text-sm text-error">
                  {maxShownError}
                </p>
              )}
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Categories</legend>
            {categoriesError ? (
              <div className="flex items-center justify-between gap-2 text-sm">
                <p role="alert" className="text-error">
                  {categoriesError}
                </p>
                {onCategoriesRetry && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={onCategoriesRetry}
                  >
                    Try again
                  </button>
                )}
              </div>
            ) : categoriesPending ? (
              <p role="status" className="text-sm text-base-content/60">
                Loading categories…
              </p>
            ) : (
              <>
                <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  {(['expense', 'income'] as const).map((kind) => (
                    <div
                      key={kind}
                      className="max-h-44 space-y-0.5 overflow-y-auto pr-1"
                    >
                      <p className="text-xs font-semibold uppercase tracking-wide text-base-content/60">
                        {kind}
                      </p>
                      {categories[kind].length === 0 ? (
                        <p className="text-sm text-base-content/60">
                          None yet.
                        </p>
                      ) : (
                        categories[kind].map((category) => {
                          const selected =
                            filters.categoryId === category.id ||
                            (filters.categoryIds?.includes(category.id) ??
                              false)
                          return (
                            <label
                              key={category.id}
                              className="flex cursor-pointer items-center gap-2 py-0.5 text-sm"
                            >
                              <input
                                type="checkbox"
                                className="checkbox checkbox-sm"
                                checked={selected}
                                disabled={!selected && atCategoryCap}
                                onChange={() => toggleCategory(category.id)}
                              />
                              <span className="truncate">{category.name}</span>
                            </label>
                          )
                        })
                      )}
                    </div>
                  ))}
                </div>
                <p className="text-xs text-base-content/60">
                  {selectedCategoryCount} of {MAX_FILTER_ENTRIES} categories
                  selected
                </p>
              </>
            )}
          </fieldset>

          <div className="space-y-2">
            <label htmlFor={`${id}-tags`} className="block text-sm font-medium">
              Tags
            </label>
            {(filters.tags?.length ?? 0) > 0 && (
              <ul
                className="flex flex-wrap gap-1.5"
                aria-label="Tags the filter requires"
              >
                {(filters.tags ?? []).map((tag, index) => (
                  <li key={`${tag}-${index}`}>
                    <span className="badge badge-ghost badge-sm gap-0.5">
                      {tag}
                      <TooltipButton
                        type="button"
                        className="ml-0.5 text-base-content/60 hover:text-error"
                        aria-label={`Remove tag filter ${tag}`}
                        onClick={() =>
                          onChange({
                            tags: (filters.tags ?? []).filter(
                              (_, at) => at !== index,
                            ),
                          })
                        }
                      >
                        ×
                      </TooltipButton>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <input
              id={`${id}-tags`}
              className="input w-full"
              list={`${id}-tag-options`}
              autoComplete="off"
              placeholder={
                tagsAtCap
                  ? `Up to ${MAX_FILTER_ENTRIES} tags — remove one first`
                  : 'Add a tag — Enter adds it'
              }
              disabled={tagsAtCap}
              value={tagDraft}
              onBlur={() => commitTag()}
              onChange={(event) => {
                const next = event.target.value
                if (/[,\n]$/.test(next)) commitTag()
                else setTagDraft(next)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || tagDraft.trim() === '') return
                // Enter commits the pending tag instead of submitting
                // anything — the standard tag-composer behaviour.
                event.preventDefault()
                commitTag()
              }}
            />
            <datalist id={`${id}-tag-options`}>
              {tagSuggestionsLeft.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
            <p className="text-xs text-base-content/60">
              The transaction must have every listed tag.
            </p>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="toggle toggle-sm"
              checked={filters.recurring === true}
              onChange={(event) =>
                onChange({
                  recurring: event.target.checked ? true : undefined,
                })
              }
            />
            Recurring only
          </label>
        </div>
      )}
    </div>
  )
}
