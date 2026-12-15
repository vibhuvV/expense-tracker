/**
 * Goals query keys (Architecture §9: one family for the whole feature,
 * same convention as insights/budgets). The list is the only read model
 * today — progress lives on the goal DTO itself.
 *
 * Keys live apart from the query factories so cross-feature invalidation
 * can import them without dragging the server-function graph into a
 * client bundle (or a client test) — the same server chain that a query
 * factory needs and a mutation-only importer must never load.
 */
export const goalsKeys = {
  /** Root of every goals query; prefix-matches everything below it. */
  root: (userId: string) => ['goals', userId] as const,
  /** The goals list with live progress (the page and the dashboard widget). */
  list: (userId: string) => [...goalsKeys.root(userId), 'list'] as const,
}
