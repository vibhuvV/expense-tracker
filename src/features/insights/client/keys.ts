import type { QueryClient } from '@tanstack/react-query'

/**
 * Insights query keys (Architecture §9: `['insights', …]`, one family for
 * the whole feature). The month is part of the key, with `null` standing
 * for "the server's default month" — the same convention the calendar and
 * upcoming families use, so a transaction change can invalidate everything
 * through the transactions feature's helper.
 *
 * Keys live apart from the query factories so cross-feature invalidation
 * can import them without dragging the server-function graph into a
 * client bundle (or a client test) — the same server chain that a query
 * factory needs and a mutation-only importer must never load.
 */
export const insightsKeys = {
  /** Root of every insights query; prefix-matches every month. */
  root: (userId: string) => ['insights', userId] as const,
  /** The dashboard month read model (KPIs, series, categories). */
  dashboard: (userId: string, month?: string) =>
    [...insightsKeys.root(userId), 'dashboard', month ?? null] as const,
  /** The month's insight cards. */
  cards: (userId: string, month?: string) =>
    [...insightsKeys.root(userId), 'cards', month ?? null] as const,
}

/** One helper for the aggregate: dashboard + cards, every month. */
export function invalidateInsights(client: QueryClient, userId: string) {
  return client.invalidateQueries({ queryKey: insightsKeys.root(userId) })
}
