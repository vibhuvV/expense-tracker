import { investmentReviewKey } from '../../investments/client/keys'
import { queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'

import { invalidateHealthScore } from '../../health-score/client/keys'
import type { RuleFilters } from '../schema'
import {
  calendarDay,
  calendarMonth,
  getRule,
  getRuleDraftFromTransaction,
  getUpcomingBills,
  listRuleRevisions,
  listRuleTrash,
  listRules,
} from '../server/functions'
import {
  calendarDayKeys,
  calendarKeys,
  recurringKeys,
  upcomingKeys,
} from './keys'
import { readRecurringError } from './request-error'

export {
  calendarDayKeys,
  calendarKeys,
  recurringKeys,
  upcomingKeys,
} from './keys'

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

/** AC14.2: one rule's edit history, newest first (capped). */
export function ruleRevisionsQuery(userId: string, ruleId: string) {
  return queryOptions({
    queryKey: recurringKeys.revisions(userId, ruleId),
    queryFn: async ({ signal }) => {
      try {
        return await listRuleRevisions({ data: { id: ruleId }, signal })
      } catch (error) {
        throw new Error(
          (await readRecurringError(error, 'Could not load the history.'))
            .message,
        )
      }
    },
  })
}

/** AC14.1: the rules' Trash entries (capped, newest deletion first). */
export function ruleTrashQuery(userId: string) {
  return queryOptions({
    queryKey: recurringKeys.trash(userId),
    queryFn: async ({ signal }) => {
      try {
        return await listRuleTrash({ signal })
      } catch (error) {
        throw new Error(
          (await readRecurringError(error, 'Could not load the deleted rules.'))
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

/**
 * One helper for the aggregate: rules (including their Trash), upcoming
 * and both calendar families, plus the health score (8.4 handoff — every
 * rule change can move the current-month components). Callers that can
 * also surface a newly generated transaction (create, resume, cancel…)
 * chain the transactions feature's own invalidation helper alongside
 * this one.
 *
 * Defined HERE, not in keys.ts: it composes another feature's invalidator
 * (a server-function chain), and keys must stay loadable by mutation-only
 * importers without dragging any server graph in.
 */
export function invalidateRecurring(client: QueryClient, userId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: investmentReviewKey(userId) }),
    client.invalidateQueries({ queryKey: recurringKeys.root(userId) }),
    client.invalidateQueries({ queryKey: upcomingKeys.root(userId) }),
    client.invalidateQueries({ queryKey: calendarKeys.root(userId) }),
    client.invalidateQueries({ queryKey: calendarDayKeys.root(userId) }),
    invalidateHealthScore(client, userId),
  ])
}
