import type { QueryClient } from '@tanstack/react-query'

import type { TransactionDto } from '../schema'
import { transactionKeys } from './queries'

/**
 * Quick-add recency heuristics (AC4.2), derived ONLY from what is already in
 * the query cache — these helpers never fetch.

 * `collectRecentTransactions` flattens every cached transactions-list page
 * for the user (across all loaded months and filter combinations), orders it
 * the way the server orders the list (date desc, with createdAt as the
 * recency tiebreak — both ISO strings, so lexicographic compare is exact)
 * and caps the result. The dialog derives the five most recently used
 * categories per kind from this slice; the tag suggestions come from the
 * same transactions' tags.
 */
export function collectRecentTransactions(
  client: QueryClient,
  userId: string,
  limit = 50,
): TransactionDto[] {
  const queries = client
    .getQueryCache()
    .findAll({ queryKey: transactionKeys.listRoot(userId) })
  const items: TransactionDto[] = []
  for (const query of queries) {
    const data = query.state.data as
      { pages?: Array<{ items: TransactionDto[] }> } | undefined
    for (const page of data?.pages ?? []) items.push(...page.items)
  }
  return items
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
    )
    .slice(0, limit)
}

/** Existing tag names for type-ahead: first spelling wins, A–Z, capped. */
export function tagSuggestions(recent: TransactionDto[], limit = 15): string[] {
  const seen = new Set<string>()
  for (const transaction of recent) {
    for (const tag of transaction.tags) {
      const key = tag.toLowerCase()
      if (!seen.has(key)) seen.add(key)
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b)).slice(0, limit)
}
