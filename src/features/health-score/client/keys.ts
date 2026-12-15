import type { QueryClient } from '@tanstack/react-query'

/**
 * Health-score query keys (Architecture §9: one family per feature, the
 * same convention as insights/goals/budgets). The score has no client
 * input — the server picks the user's current month itself (ADR-0006) —
 * so the only key below the root is the score itself.
 *
 * Keys — and the invalidator below — live apart from the query factories
 * so cross-feature invalidation can import them without dragging the
 * server-function graph into a client bundle (or a client test) — the
 * same server chain that a query factory needs and a mutation-only
 * importer must never load.
 */
export const healthScoreKeys = {
  /** Root of every health-score query; prefix-matches everything below. */
  root: (userId: string) => ['health-score', userId] as const,
  /** The 0–100 score with its five components (always the current month). */
  score: (userId: string) =>
    [...healthScoreKeys.root(userId), 'score'] as const,
}

/**
 * One helper for the aggregate's invalidation. A pure query-client key
 * operation over the builders above: mutating features compose it (one
 * line per invalidation helper) without importing anything server-side.
 */
export function invalidateHealthScore(client: QueryClient, userId: string) {
  return client.invalidateQueries({ queryKey: healthScoreKeys.root(userId) })
}
