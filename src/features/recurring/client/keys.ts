import type { QueryClient } from '@tanstack/react-query'

import type { RuleFilters } from '../schema'

/**
 * Recurring query keys (Architecture §7 conventions, mirroring the
 * transactions feature): the rules list, the "Make recurring" draft, the
 * deep-linked rule, the upcoming-bills projection, and the calendar read
 * models. One invalidation helper covers the whole aggregate — every rule
 * change can move the rules list, the calendar projection AND the calendar
 * grids, and a posted transaction moves the calendar days too.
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

/**
 * One helper for the aggregate: rules + upcoming + both calendar families.
 * Callers that can also surface a newly generated transaction (create,
 * resume, cancel…) chain the transactions feature's own invalidation
 * helper alongside this one.
 */
export function invalidateRecurring(client: QueryClient, userId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: recurringKeys.root(userId) }),
    client.invalidateQueries({ queryKey: upcomingKeys.root(userId) }),
    client.invalidateQueries({ queryKey: calendarKeys.root(userId) }),
    client.invalidateQueries({ queryKey: calendarDayKeys.root(userId) }),
  ])
}
