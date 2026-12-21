/**
 * Filter-bar URL state (AC12.1–AC12.3, task 8.1). The URL is the state: every
 * active filter is a search param, so a filtered view survives reloads and is
 * shareable. This module owns three mappings over the feature contract's
 * `listQuery` so the route stays thin and the list query, the chip row and the
 * CSV export can never drift apart:
 *
 * - `transactionsSearchSchema` — validates the RAW search params. Array
 *   params are single COMMA-JOINED strings in the address bar
 *   (`categoryIds=a,b`, `tags=x,y` — tag names cannot contain commas:
 *   parseTagText splits on them), `q` and the amount bounds stay RAW rupee
 *   strings (ListQuery = z.input — no client-side money parsing), and
 *   `recurring` accepts the `true` the router serialises. Anything malformed
 *   validates to `undefined`, so a hand-edited or stale link never breaks
 *   the page — it just shows the unfiltered view.
 * - `encodeFilters` / `toQueryFilters` — search shape ⇄ `ListQuery`.
 * - `transactionsCsvHref` — the AC13.3 export link: same filters minus
 *   cursor/pageSize, with arrays expanded to REPEATED params (the CSV
 *   route's confirmed contract — see that function).
 */
import { z } from 'zod'

import {
  AmountParseError,
  parseAmount,
  type AmountParseFailure,
} from '../../../lib/money'
import { listQuery } from '../schema'
import type { ListQuery, TransactionKind } from '../schema'

/**
 * The CSV export endpoint (task 8.2, AC13.3) — an `<a href>`, never a fetch,
 * so the browser's own download UX applies and the filters stay visible in
 * the address bar.
 */
export const TRANSACTIONS_CSV_PATH = '/api/export/transactions.csv'

/** ≤10 entries, comma-separated, each a UUID — the encoded `categoryIds`. */
const csvIds = z
  .string()
  .refine((raw) => {
    const ids = raw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
    return (
      ids.length > 0 &&
      ids.length <= 10 &&
      ids.every((id) => z.uuid().safeParse(id).success)
    )
  }, 'Not a valid category filter.')
  .optional()
  .catch(undefined)

/** ≤10 entries, comma-separated, each 1–30 characters — the encoded `tags`. */
const csvTags = z
  .union([z.string(), z.number()])
  .transform((value) => String(value))
  .refine((raw) => {
    const tags = raw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
    return (
      tags.length > 0 &&
      tags.length <= 10 &&
      tags.every((tag) => tag.length <= 30)
    )
  }, 'Not a valid tag filter.')
  .optional()
  .catch(undefined)

/**
 * A RAW rupee string that the contract can parse — validation only, the
 * value itself is forwarded untouched (the server owns the one parse). The
 * router JSON-parses numeric-looking params into real numbers (the URL
 * "amountMin=500" arrives as 500), so the number form is accepted back into
 * its string representation.
 */
const rawAmount = z
  .union([z.string().max(32), z.number()])
  .transform((value) => String(value))
  .refine((value) => {
    try {
      parseAmount(value)
      return true
    } catch {
      return false
    }
  }, 'Not a valid amount.')
  .optional()
  .catch(undefined)

/**
 * The router serialises `true` as the unquoted JSON value (so a round trip
 * arrives back as the boolean), while hand-typed links may carry the string
 * "true" or "1". No transform: the validated output equals the raw input,
 * which keeps the router's read and write search types identical —
 * `toQueryFilters` normalises to a real boolean for the contract.
 */
const urlTrue = z
  .union([z.literal(true), z.literal('true'), z.literal('1')])
  .optional()
  .catch(undefined)

/**
 * The route's search params — every malformed value degrades to `undefined`
 * (`.catch`), mirroring how the params themselves are optional.
 */
export const transactionsSearchSchema = z.object({
  month: listQuery.shape.month.optional().catch(undefined),
  paymentMethod: listQuery.shape.paymentMethod.catch(undefined),
  reportingClassification:
    listQuery.shape.reportingClassification.catch(undefined),
  cardId: listQuery.shape.cardId.catch(undefined),
  kind: listQuery.shape.kind.optional().catch(undefined),
  // Insight cards deep-link into a pre-filtered list (singular alias).
  categoryId: listQuery.shape.categoryId.optional().catch(undefined),
  categoryIds: csvIds,
  tags: csvTags,
  amountMin: rawAmount,
  amountMax: rawAmount,
  from: listQuery.shape.from.optional().catch(undefined),
  to: listQuery.shape.to.optional().catch(undefined),
  // The router JSON-parses numeric-looking params ("q=250" arrives as the
  // number 250) — accept that form and keep the raw text.
  q: z
    .union([z.string().max(100), z.number()])
    .transform((value) => String(value))
    .optional()
    .catch(undefined),
  recurring: urlTrue,
})
export type TransactionsSearch = z.infer<typeof transactionsSearchSchema>

/** `categoryIds=a,b` / `tags=x,y` → arrays for the contract's `ListQuery`. */
function splitCsv(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  return entries.length > 0 ? entries : undefined
}

/**
 * Search params → the list query's filters. The month default (the view is
 * always month-scoped when no range is set) is resolved here — the month XOR
 * range rule is enforced by construction: a range leaves `month` undefined.
 */
export function toQueryFilters(
  search: TransactionsSearch,
  currentMonth: string,
): ListQuery {
  const rangeActive = search.from !== undefined || search.to !== undefined
  return {
    month: rangeActive ? undefined : (search.month ?? currentMonth),
    kind: search.kind,
    reportingClassification: search.reportingClassification,
    paymentMethod: search.paymentMethod,
    cardId: search.cardId,
    categoryId: search.categoryId,
    categoryIds: splitCsv(search.categoryIds),
    tags: splitCsv(search.tags),
    amountMin: search.amountMin,
    amountMax: search.amountMax,
    from: search.from,
    to: search.to,
    q: search.q,
    recurring: search.recurring !== undefined ? true : undefined,
  }
}

/** `ListQuery` → search params: arrays comma-join back, booleans to `true`. */
export function encodeFilters(filters: ListQuery): TransactionsSearch {
  return {
    month: filters.month,
    kind: filters.kind,
    reportingClassification: filters.reportingClassification,
    paymentMethod: filters.paymentMethod,
    cardId: filters.cardId,
    categoryId: filters.categoryId,
    categoryIds: filters.categoryIds?.join(','),
    tags: filters.tags?.join(','),
    amountMin: filters.amountMin,
    amountMax: filters.amountMax,
    from: filters.from,
    to: filters.to,
    q: filters.q,
    recurring: filters.recurring === true ? true : undefined,
  }
}

/**
 * The route's navigation semantics, kept pure so the route file stays a
 * thin shell and every param rule is testable.
 */

/**
 * Month navigation: "today" clears the param (the default month IS the URL
 * default); a range is replaced (a month and a range cannot filter one
 * list); a card's deep-linked category pre-filter belongs to the month it
 * explained, so it clears too. Every other filter (q, tags, amounts,
 * recurring, the user's own categoryIds) is month-independent and stays.
 */
export function applyMonthChange(
  previous: TransactionsSearch,
  next: string,
  currentMonth: string,
): TransactionsSearch {
  return {
    ...previous,
    month: next === currentMonth ? undefined : next,
    from: undefined,
    to: undefined,
    categoryId: undefined,
  }
}

/**
 * Kind-tab switch: a card's category pre-filter belongs to the kind it
 * explained — keeping it under the opposite kind tab would guarantee an
 * empty list. Everything else stays.
 */
export function applyKindChange(
  previous: TransactionsSearch,
  next: TransactionKind | undefined,
): TransactionsSearch {
  return {
    ...previous,
    kind: next,
    categoryId: undefined,
    reportingClassification:
      next === 'income' || next === 'transfer'
        ? undefined
        : previous.reportingClassification,
  }
}

/**
 * AC12.2, one action: every filter param is stripped — including kind —
 * down to the bare month view (the month itself is kept: "clear the
 * filters" is not "leave the month").
 */
export function clearFilters(previous: TransactionsSearch): TransactionsSearch {
  return { month: previous.month }
}

/**
 * Merges a filter-bar change into the current filters. The month XOR range
 * rule (the schema's own superRefine, mirrored client-side so the URL never
 * carries a combination the server would reject): writing a range clears the
 * month and writing a month clears the range. A stale crossing bound
 * (from > to) is dropped on the side that did not change — ISO day strings
 * compare chronologically as plain text (ADR-0006).
 */
export function mergeFilters(
  current: ListQuery,
  change: Partial<ListQuery>,
): ListQuery {
  const setsRange = change.from !== undefined || change.to !== undefined
  const setsMonth = change.month !== undefined
  const next: ListQuery = { ...current, ...change }
  if (setsRange) {
    delete next.month
  } else if (setsMonth) {
    delete next.from
    delete next.to
  }
  if (next.from !== undefined && next.to !== undefined && next.from > next.to) {
    if (change.from !== undefined) delete next.to
    else delete next.from
  }
  if (next.categoryIds && next.categoryIds.length === 0) {
    delete next.categoryIds
  }
  if (next.tags && next.tags.length === 0) delete next.tags
  if (next.q !== undefined && next.q.trim() === '') delete next.q
  return next
}

/**
 * True when a filter beyond the month window is active — the filtered-empty
 * state and the chip row key off this (month and kind have visible controls
 * of their own; the chips cover the filters that would otherwise be
 * invisible, such as a deep-linked `?categoryId=`).
 */
export function hasSearchFilters(filters: ListQuery): boolean {
  return (
    filters.reportingClassification !== undefined ||
    filters.paymentMethod !== undefined ||
    filters.cardId !== undefined ||
    filters.q !== undefined ||
    filters.from !== undefined ||
    filters.to !== undefined ||
    filters.amountMin !== undefined ||
    filters.amountMax !== undefined ||
    filters.categoryId !== undefined ||
    (filters.categoryIds?.length ?? 0) > 0 ||
    (filters.tags?.length ?? 0) > 0 ||
    filters.recurring === true
  )
}

/**
 * How many filters "Clear filters" will strip — kind included (the reset
 * target is the bare month view), month excluded (it is kept). Feeds the
 * Filters button's badge.
 */
export function activeFilterCount(filters: ListQuery): number {
  const singles = [
    filters.kind !== undefined,
    filters.reportingClassification !== undefined,
    filters.paymentMethod !== undefined,
    filters.cardId !== undefined,
    filters.q !== undefined,
    filters.from !== undefined,
    filters.to !== undefined,
    filters.amountMin !== undefined,
    filters.amountMax !== undefined,
    filters.categoryId !== undefined,
    filters.recurring === true,
  ].filter(Boolean).length
  return (
    singles + (filters.categoryIds?.length ?? 0) + (filters.tags?.length ?? 0)
  )
}

/**
 * The AC13.3 export link (task 8.2 contract, confirmed): the page's filters
 * minus cursor/pageSize. Array params EXPAND into repeated keys —
 * `?tags=food&tags=travel`, one `categoryIds=` per id — because the export
 * route reads repeatable params, not the page's comma-joined address-bar
 * form (a joined "a,b" would arrive as one literal tag). `recurring`
 * travels as `recurring=true`; empty params are omitted. The route parses
 * these with the same `listQuery` contract, so the download always matches
 * what is on screen.
 */
export function transactionsCsvHref(filters: ListQuery): string {
  const params = new URLSearchParams()
  if (filters.month !== undefined) params.set('month', filters.month)
  if (filters.reportingClassification)
    params.set('reportingClassification', filters.reportingClassification)
  if (filters.paymentMethod) params.set('paymentMethod', filters.paymentMethod)
  if (filters.cardId) params.set('cardId', filters.cardId)
  if (filters.kind !== undefined) params.set('kind', filters.kind)
  if (filters.categoryId !== undefined) {
    params.set('categoryId', filters.categoryId)
  }
  for (const id of filters.categoryIds ?? []) params.append('categoryIds', id)
  for (const tag of filters.tags ?? []) params.append('tags', tag)
  if (filters.amountMin !== undefined) {
    params.set('amountMin', filters.amountMin)
  }
  if (filters.amountMax !== undefined) {
    params.set('amountMax', filters.amountMax)
  }
  if (filters.from !== undefined) params.set('from', filters.from)
  if (filters.to !== undefined) params.set('to', filters.to)
  if (filters.q !== undefined) params.set('q', filters.q)
  if (filters.recurring !== undefined) params.set('recurring', 'true')
  const query = params.toString()
  return query === ''
    ? TRANSACTIONS_CSV_PATH
    : `${TRANSACTIONS_CSV_PATH}?${query}`
}

/** Copy for the amount fields' inline validation — mirrors the contract's. */
const AMOUNT_FIELD_MESSAGES: Record<AmountParseFailure, string> = {
  empty: 'Enter an amount.',
  sign: 'The amount must be positive.',
  format: 'Enter a number, like 1,250.50.',
  decimals: 'Use at most 2 decimals.',
  zero: 'Enter an amount greater than zero.',
  range: 'That amount is too large.',
}

/**
 * Inline validation for the raw amount fields (the same one-authoritative-
 * parse rule as everywhere else — parseAmount for the check, the raw string
 * still travels to the server untouched). Empty is valid: the bound is off.
 */
export function amountFieldError(raw: string): string | null {
  if (raw.trim() === '') return null
  try {
    parseAmount(raw)
    return null
  } catch (error) {
    const reason =
      error instanceof AmountParseError ? error.reason : ('format' as const)
    return AMOUNT_FIELD_MESSAGES[reason]
  }
}
