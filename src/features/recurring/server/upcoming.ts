/**
 * Upcoming bills projection (task 4.5, AC6.1–AC6.5, Architecture §6):
 * "a projection, never stored" — occurrencesBetween over the user's ACTIVE,
 * non-trashed rules, end dates respected inclusively. Pure integer math
 * over ISO day strings; `today` always arrives as a parameter (ADR-0006).
 *
 * Two views in one response:
 * - the next-30-days list `[today, today + 29]` with per-currency period
 *   totals (AC6.3 — amounts are NEVER summed across currencies, ADR-0005);
 * - the month grid for the requested month (default: today's month), whose
 *   occurrences follow the SCHEDULE (not generate_from_date): the grid is
 *   a calendar of the month, including days already past, while generation
 *   itself stays governed by generate_from_date in the materialiser.
 */
import type { Scope } from '../../../db/owned'
import { addDays, dayNumberOf, monthRange } from '../../../lib/dates'
import { sumMinor } from '../../../lib/money'
import { occurrencesBetween, type Schedule } from '../engine/schedule'
import {
  upcomingQuery,
  type CurrencyTotal,
  type MonthDay,
  type MonthOccurrence,
  type UpcomingBill,
  type UpcomingBills,
} from '../schema'
import * as repo from './repo'
import { parseRecurringInput } from './validation'

/** AC6.1: the chronological window is exactly 30 days, today inclusive. */
const WINDOW_DAYS = 30

/** The last day of `[today, today + WINDOW_DAYS)` (inclusive engine bound). */
function windowEnd(today: string): string {
  return addDays(today, WINDOW_DAYS - 1)
}

/** Every due date of the schedule in [from, to] clipped by an end date. */
export function clippedOccurrences(
  schedule: Schedule,
  from: string,
  to: string,
  endDate: string | null,
): string[] {
  const effectiveTo = endDate !== null && endDate < to ? endDate : to
  if (effectiveTo < from) return []
  return occurrencesBetween(schedule, from, effectiveTo)
}

/** Per-currency totals; never sums across currencies (ADR-0005). */
export function totalsByCurrency(
  entries: Array<{ currency: string; amountMinor: number }>,
): CurrencyTotal[] {
  const totals = new Map<string, CurrencyTotal>()
  for (const entry of entries) {
    const current = totals.get(entry.currency) ?? {
      currency: entry.currency,
      amountMinor: 0,
    }
    current.amountMinor = sumMinor(current.amountMinor, entry.amountMinor)
    totals.set(entry.currency, current)
  }
  // Deterministic order: currency code, then amount.
  return [...totals.values()].sort(
    (a, b) =>
      (a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0) ||
      a.amountMinor - b.amountMinor,
  )
}

/** Code-unit comparisons keep the sort deterministic across runtimes. */
export function byTitleThenId(
  a: { title: string; ruleId: string },
  b: { title: string; ruleId: string },
): number {
  if (a.title !== b.title) return a.title < b.title ? -1 : 1
  return a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0
}

/**
 * Builds the projection for the caller's `today` (an ISO day computed in
 * the user's zone — this module never derives "today" itself).
 */
export async function upcomingBills(
  scope: Scope,
  input: unknown,
): Promise<UpcomingBills> {
  const query = parseRecurringInput(upcomingQuery, input)
  const { today } = query
  const month = query.month ?? today.slice(0, 7)

  const rules = await repo.listRulesWithCategory(scope, { status: 'active' })

  type RuleProjection = {
    rule: (typeof rules)[number]['rule']
    isInvestment: boolean
    category: (typeof rules)[number]['category']
    /** Due dates inside the 30-day window (end date respected). */
    windowDates: string[]
    /** Due dates inside the requested month (end date respected). */
    monthDates: string[]
  }
  const projections: RuleProjection[] = []
  const end = windowEnd(today)
  const range = monthRange(month)
  const monthLastDay = addDays(range.endExclusive, -1)

  for (const { rule, category, isInvestment } of rules) {
    const schedule: Schedule = {
      frequency: rule.frequency,
      startDate: rule.startDate,
    }
    projections.push({
      rule,
      category,
      isInvestment,
      windowDates: clippedOccurrences(schedule, today, end, rule.endDate),
      monthDates: clippedOccurrences(
        schedule,
        range.start,
        monthLastDay,
        rule.endDate,
      ),
    })
  }

  // AC6.1/AC6.2: the chronological bill list.
  const items: UpcomingBill[] = []
  for (const { rule, category, isInvestment, windowDates } of projections) {
    for (const dueDate of windowDates) {
      items.push({
        ruleId: rule.id,
        title: rule.title,
        kind: rule.kind,
        isInvestment,
        amountMinor: rule.amountMinor,
        currency: rule.currency,
        categoryName: category?.name ?? '',
        categoryColor: category?.color ?? '',
        categoryIcon: category?.icon ?? '',
        dueDate,
        daysUntil: dayNumberOf(dueDate) - dayNumberOf(today),
        postsToday: dueDate === today,
      })
    }
  }
  items.sort(
    (a, b) =>
      (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0) ||
      byTitleThenId(a, b),
  )
  const next30DaysTotals = totalsByCurrency(items)

  // The month grid: one entry per day that has at least one occurrence.
  const byDay = new Map<string, MonthOccurrence[]>()
  const monthFlatten: Array<{ currency: string; amountMinor: number }> = []
  for (const { rule, isInvestment, monthDates } of projections) {
    for (const dueDate of monthDates) {
      const occurrences = byDay.get(dueDate) ?? []
      occurrences.push({
        ruleId: rule.id,
        title: rule.title,
        kind: rule.kind,
        isInvestment,
        amountMinor: rule.amountMinor,
        currency: rule.currency,
      })
      byDay.set(dueDate, occurrences)
      monthFlatten.push({
        currency: rule.currency,
        amountMinor: rule.amountMinor,
      })
    }
  }
  const days: MonthDay[] = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, occurrences]) => {
      const sorted = occurrences.sort(byTitleThenId)
      return {
        date,
        occurrences: sorted,
        totals: totalsByCurrency(sorted),
      }
    })

  return {
    today,
    month,
    items,
    next30DaysTotals,
    monthGrid: {
      month,
      days,
      totals: totalsByCurrency(monthFlatten),
    },
  }
}
