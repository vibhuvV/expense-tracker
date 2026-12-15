import type { RuleFilters } from '../schema'

/**
 * Recurring query keys (Architecture §7 conventions, mirroring the
 * transactions feature): the rules list, the "Make recurring" draft, the
 * deep-linked rule, the upcoming-bills projection, the calendar read
 * models and the rules' Trash entries. One invalidation helper — now in
 * queries.ts, because it composes the health-score feature's invalidator
 * and keys must stay free of server-function chains — covers the whole
 * aggregate: every rule change can move the rules list, the rules'
 * Trash, the calendar projection AND the calendar grids, and a posted
 * transaction moves the calendar days too.
 *
 * Keys live apart from the query factories so cross-feature invalidation
 * can import them without dragging the server-function graph into a
 * client bundle (or a client test) — the same server chain that a query
 * factory needs and a mutation-only importer must never load.
 */
export const recurringKeys = {
  /** Root of every recurring-rule query; prefix-matches all filters. */
  root: (userId: string) => ['recurring', userId] as const,
  list: (userId: string, filters: RuleFilters) =>
    [...recurringKeys.root(userId), filters] as const,
  /** AC5.9 prefill draft fetched from a source transaction (?draft=). */
  draft: (userId: string, transactionId: string) =>
    [...recurringKeys.root(userId), 'draft', transactionId] as const,
  /** AC6.4 deep link: one rule fetched for the dialog (?rule=). */
  open: (userId: string, ruleId: string) =>
    [...recurringKeys.root(userId), 'rule', ruleId] as const,
  /** AC14.2: one rule's edit history, newest first (capped). Nested under
   * the root so the aggregate invalidation refreshes open history too. */
  revisions: (userId: string, ruleId: string) =>
    [...recurringKeys.root(userId), 'revisions', ruleId] as const,
  /** AC14.1: the rules' Trash entries (one capped list, no cursor). Nested
   * under the root so the aggregate invalidation refreshes the Trash too —
   * every rule mutation therefore covers both the lists and the Trash. */
  trash: (userId: string) => [...recurringKeys.root(userId), 'trash'] as const,
}

/** The upcoming-bills projection family (?month= calendar). */
export const upcomingKeys = {
  root: (userId: string) => ['upcoming', userId] as const,
  bills: (userId: string, month?: string) =>
    [...upcomingKeys.root(userId), month ?? null] as const,
}

/**
 * The calendar read models (owner redesign): one month of per-day
 * income/expense totals and one day's full entry list, each cached per
 * month/date under its own key family.
 */
export const calendarKeys = {
  root: (userId: string) => ['calendar', userId] as const,
  month: (userId: string, month?: string) =>
    [...calendarKeys.root(userId), month ?? null] as const,
}

export const calendarDayKeys = {
  root: (userId: string) => ['calendarDay', userId] as const,
  day: (userId: string, date: string) =>
    [...calendarDayKeys.root(userId), date] as const,
}
