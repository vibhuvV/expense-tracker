import { queryOptions, type QueryClient } from '@tanstack/react-query'

import type { RuleFilters } from '../schema'
import {
  calendarDay,
  calendarMonth,
  getRule,
  getRuleDraftFromTransaction,
  getUpcomingBills,
  listRules,
} from '../server/functions'
import { readRecurringError } from './request-error'

/**
 * Recurring query keys (Architecture §7 conventions, mirroring the
 * transactions feature): the rules list, the "Make recurring" draft, the
 * deep-linked rule, the upcoming-bills projection, and the calendar read
 * models. One invalidation helper covers the whole aggregate — every rule
 * change can move the rules list, the calendar projection AND the calendar
 * grids, and a posted transaction moves the calendar days too.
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

/** The rules list (AC5.8), filtered by status; undefined = every status. */
export function recurringRulesQuery(userId: string, filters: RuleFilters) {
  return queryOptions({
    queryKey: recurringKeys.list(userId, filters),
    queryFn: async ({ signal }) => {
      try {
        return await listRules({ data: filters, signal })
      } catch (error) {
        throw new Error(
          (await readRecurringError(error, 'Could not load recurring rules.'))
            .message,
        )
      }
    },
  })
}

/** AC6.1–AC6.5: the next-30-days list plus the month grid. */
export function upcomingBillsQuery(userId: string, month?: string) {
  return queryOptions({
    queryKey: upcomingKeys.bills(userId, month),
    queryFn: async ({ signal }) => {
      try {
        return await getUpcomingBills({ data: month ? { month } : {}, signal })
      } catch (error) {
        throw new Error(
          (await readRecurringError(error, 'Could not load upcoming bills.'))
            .message,
        )
      }
    },
  })
}

/** AC5.9: prefill for the create-rule form from an existing transaction. */
export function ruleDraftQuery(userId: string, transactionId: string) {
  return queryOptions({
    queryKey: recurringKeys.draft(userId, transactionId),
    queryFn: async ({ signal }) => {
      try {
        return await getRuleDraftFromTransaction({
          data: { transactionId },
          signal,
        })
      } catch (error) {
        throw new Error(
          (
            await readRecurringError(
              error,
              'Could not load that transaction for prefill.',
            )
          ).message,
        )
      }
    },
  })
}

/** AC6.4: one rule for the dialog opened from a calendar deep link. */
export function openRuleQuery(userId: string, ruleId: string) {
  return queryOptions({
    queryKey: recurringKeys.open(userId, ruleId),
    queryFn: async ({ signal }) => {
      try {
        return await getRule({ data: { id: ruleId }, signal })
      } catch (error) {
        throw new Error(
          (await readRecurringError(error, 'Could not load that rule.'))
            .message,
        )
      }
    },
  })
}

/**
 * One month of per-day income/expense totals (calendar redesign). The
 * browser sends only the month — "today" is injected server-side in the
 * user's zone (ADR-0006), which is what drives the past/today styling.
 */
export function calendarMonthQuery(userId: string, month?: string) {
  return queryOptions({
    queryKey: calendarKeys.month(userId, month),
    queryFn: async ({ signal }) => {
      try {
        return await calendarMonth({
          data: month ? { month } : {},
          signal,
        })
      } catch (error) {
        throw new Error(
          (await readRecurringError(error, 'Could not load the calendar.'))
            .message,
        )
      }
    },
  })
}

/** One day's full entry list; cached per date for reopen without refetch. */
export function calendarDayQuery(userId: string, date: string) {
  return queryOptions({
    queryKey: calendarDayKeys.day(userId, date),
    queryFn: async ({ signal }) => {
      try {
        return await calendarDay({ data: { date }, signal })
      } catch (error) {
        throw new Error(
          (await readRecurringError(error, 'Could not load that day.')).message,
        )
      }
    },
  })
}
