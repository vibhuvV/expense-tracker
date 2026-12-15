import { X } from 'lucide-react'

import { TooltipButton } from '../../../components/tooltip-button'
import { useDateFormat } from '../../../hooks/use-date-format'
import { formatDay } from '../../../components/format'
import { formatMoney, parseAmount } from '../../../lib/money'
import type { ListQuery } from '../schema'
import { mergeFilters } from '../client/filters'

interface ActiveFilterChipsProps {
  /** The current filters — one chip per active search filter. */
  filters: ListQuery
  /**
   * Names a category id for display (the page resolves names from the
   * categories cache). Returning undefined falls back to a neutral label so
   * a chip never shows a raw UUID (BACKLOG #38: the deep-link chip must
   * NAME the category).
   */
  categoryName: (id: string) => string | undefined
  /** Removes exactly one filter; receives the next filter set. */
  onChange: (next: ListQuery) => void
}

/** ₹-formatted display of a committed raw amount bound, falling back to text. */
function amountLabel(raw: string): string {
  try {
    return formatMoney(parseAmount(raw), 'INR')
  } catch {
    return raw
  }
}

/**
 * The active-filter chip row (BACKLOG #38, AC12.2): every filter that has no
 * control of its own on screen — text search, date range, amount bounds,
 * categories (a deep-linked `?categoryId=` names its category here), tags
 * and the recurring-only toggle. Clicking a chip's × removes just that
 * filter; the URL updates and the list re-queries.
 */
export function ActiveFilterChips({
  filters,
  categoryName,
  onChange,
}: ActiveFilterChipsProps) {
  const style = useDateFormat()

  const chips: Array<{ key: string; label: string; remove: () => void }> = []

  if (filters.q !== undefined) {
    chips.push({
      key: 'q',
      label: `Search: ${filters.q}`,
      remove: () => onChange(mergeFilters(filters, { q: undefined })),
    })
  }
  if (filters.from !== undefined) {
    chips.push({
      key: 'from',
      label: `From ${formatDay(filters.from, style)}`,
      remove: () => onChange(mergeFilters(filters, { from: undefined })),
    })
  }
  if (filters.to !== undefined) {
    chips.push({
      key: 'to',
      label: `Until ${formatDay(filters.to, style)}`,
      remove: () => onChange(mergeFilters(filters, { to: undefined })),
    })
  }
  if (filters.amountMin !== undefined) {
    chips.push({
      key: 'amountMin',
      label: `Min ${amountLabel(filters.amountMin)}`,
      remove: () => onChange(mergeFilters(filters, { amountMin: undefined })),
    })
  }
  if (filters.amountMax !== undefined) {
    chips.push({
      key: 'amountMax',
      label: `Max ${amountLabel(filters.amountMax)}`,
      remove: () => onChange(mergeFilters(filters, { amountMax: undefined })),
    })
  }
  if (filters.categoryId !== undefined) {
    const name = categoryName(filters.categoryId)
    chips.push({
      key: `category-${filters.categoryId}`,
      label: `Category: ${name ?? 'Category filter'}`,
      remove: () => onChange(mergeFilters(filters, { categoryId: undefined })),
    })
  }
  for (const id of filters.categoryIds ?? []) {
    const name = categoryName(id)
    chips.push({
      key: `categoryId-${id}`,
      label: `Category: ${name ?? 'Category filter'}`,
      remove: () =>
        onChange(
          mergeFilters(filters, {
            categoryIds: (filters.categoryIds ?? []).filter(
              (other) => other !== id,
            ),
          }),
        ),
    })
  }
  for (const tag of filters.tags ?? []) {
    chips.push({
      key: `tag-${tag}`,
      label: `Tag: ${tag}`,
      remove: () =>
        onChange(
          mergeFilters(filters, {
            tags: (filters.tags ?? []).filter((other) => other !== tag),
          }),
        ),
    })
  }
  if (filters.recurring === true) {
    chips.push({
      key: 'recurring',
      label: 'Recurring only',
      remove: () => onChange(mergeFilters(filters, { recurring: undefined })),
    })
  }

  if (chips.length === 0) return null

  return (
    <div
      role="list"
      aria-label="Active filters"
      className="flex flex-wrap items-center gap-1.5"
    >
      {chips.map((chip) => (
        <span
          key={chip.key}
          role="listitem"
          className="badge badge-ghost badge-sm gap-0.5 py-1.5"
        >
          <span className="max-w-56 truncate">{chip.label}</span>
          <TooltipButton
            type="button"
            className="ml-0.5 rounded-full p-0.5 text-base-content/60 hover:text-error"
            aria-label={`Remove filter: ${chip.label}`}
            onClick={chip.remove}
          >
            <X aria-hidden="true" className="size-3" />
          </TooltipButton>
        </span>
      ))}
    </div>
  )
}
