/**
 * Budgets query keys (Architecture §9: one family for the whole feature,
 * same convention as insights). The month is part of the key, with `null`
 * standing for "the server's default month", so a transaction change can
 * invalidate everything through the transactions feature's helper.
 *
 * Keys live apart from the query factories so cross-feature invalidation
 * can import them without dragging the server-function graph into a
 * client bundle (or a client test) — the same server chain that a query
 * factory needs and a mutation-only importer must never load.
 */
export const budgetsKeys = {
  /** Root of every budgets query; prefix-matches every month. */
  root: (userId: string) => ['budgets', userId] as const,
  /** The month page read model (budgets with status + the unbudgeted list). */
  month: (userId: string, month?: string) =>
    [...budgetsKeys.root(userId), 'month', month ?? null] as const,
  /** AC14.2: one budget row's edit history. Nested under the root so the
   * aggregate invalidation refreshes open history too. */
  revisions: (userId: string, budgetRowId: string) =>
    [...budgetsKeys.root(userId), 'revisions', budgetRowId] as const,
  /** AC14.1: the budgets' Trash entries (one capped list, no cursor).
   * Nested under the root so the aggregate invalidation refreshes the
   * Trash too — every budget mutation covers lists and Trash together. */
  trash: (userId: string) => [...budgetsKeys.root(userId), 'trash'] as const,
}
