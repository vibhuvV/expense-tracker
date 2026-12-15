/**
 * Net worth query keys (Architecture §9: one family for the whole feature,
 * same convention as budgets/goals). The chart's month span is part of the
 * series key, with `null` standing for "the server's default span".
 *
 * Keys live apart from the query factories so invalidation-only importers
 * never drag the server-function graph into a client bundle (or a client
 * test) — the same server chain a query factory needs and a mutation-only
 * importer must never load.
 */
import type { QueryClient } from '@tanstack/react-query'

export const netWorthKeys = {
  /** Root of every net-worth query; prefix-matches everything below it. */
  root: (userId: string) => ['net-worth', userId] as const,
  /** The accounts page read model (accounts with balances + the totals). */
  accounts: (userId: string) =>
    [...netWorthKeys.root(userId), 'accounts'] as const,
  /** The monthly as-of series for the chart (months null = the default). */
  series: (userId: string, months?: number) =>
    [...netWorthKeys.root(userId), 'series', months ?? null] as const,
  /** The recent per-account snapshot rows for the history table. */
  snapshots: (userId: string) =>
    [...netWorthKeys.root(userId), 'snapshots'] as const,
}

/**
 * One helper for the aggregate: a snapshot save (or an account
 * create/edit/archive) moves the current balances, the chart and the
 * snapshot history together. Net worth is independent of transactions —
 * no cross-feature invalidation.
 */
export function invalidateNetWorth(client: QueryClient, userId: string) {
  return client.invalidateQueries({ queryKey: netWorthKeys.root(userId) })
}
