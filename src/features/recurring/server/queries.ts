/**
 * Calendar read model (Architecture §8 read models; owner-directed calendar
 * redesign). Two views over one truth:
 *
 * - calendarMonth: per-day income/expense totals for every day of the month
 *   that has data — SQL sums of live transactions (past AND future-dated)
 *   plus recurring projections for days the ledger has not posted yet.
 * - calendarDay: the full entry list for one day — posted transactions
 *   first (income before expense, then creation order), projections after.
 *
 * Projection semantics are the upcoming view's, imported from ./upcoming so
 * the calendar grid and the 30-day bill list can never disagree: ACTIVE,
 * non-trashed rules only, inclusive end dates, engine occurrencesBetween.
 * The ledger-truth dedupe (ADR-0007) applies per day: day > today projects;
 * day === today projects only while recurring_occurrences has no POSTED
 * transaction for (rule, due_date); day < today never projects — so a
 * generated transaction whose row was later trashed stays "posted" and is
 * never resurrected as a projection (the ledger decides, not the trash).
 *
 * Amounts are integer paise (ADR-0005): the transaction sums aggregate in
 * SQL (`SUM(amount_minor)::bigint`, one grouped query over the half-open
 * month range; the INT8 parser yields numbers and throws above 2^53) and
 * totals are grouped per currency — never summed across currencies. Days
 * are ISO strings throughout (ADR-0006); `today` is always a parameter.
 */
import { gte, inArray, isNull, lt, sql } from 'drizzle-orm'

import { db } from '../../../db/client'
import { ownedFilter, type Scope } from '../../../db/owned'
import {
  isContribution,
  isSpending,
  signedExpenseMinor,
} from '../../../db/reporting'
import { addDays, monthRange } from '../../../lib/dates'
import { transactions } from '../../../db/schema'
import type { Schedule } from '../engine/schedule'
import type {
  CalendarDay,
  CalendarEntry,
  CalendarMonth,
  CalendarMonthDay,
} from '../schema'
import { calendarDayQuery, calendarMonthQuery } from '../schema'
import * as txnRepo from '../../transactions/server/repo'
import * as repo from './repo'
import { byTitleThenId, clippedOccurrences, totalsByCurrency } from './upcoming'
import { parseRecurringInput } from './validation'

/** Same full-scan cap the rules list uses for unpaginated projections. */
const DAY_ENTRY_CAP = 500

/** One cell accumulator: per-kind per-currency entries, merged at the end. */
interface DayCell {
  income: Array<{ currency: string; amountMinor: number }>
  expense: Array<{ currency: string; amountMinor: number }>
  investment: Array<{ currency: string; amountMinor: number }>
}

function cellFor(cells: Map<string, DayCell>, date: string): DayCell {
  let cell = cells.get(date)
  if (!cell) {
    cell = { income: [], expense: [], investment: [] }
    cells.set(date, cell)
  }
  return cell
}

/**
 * The month grid. `today` arrives from the server function (the signed-in
 * user's zone) — this module never derives a calendar day.
 */
export async function calendarMonth(
  scope: Scope,
  input: unknown,
): Promise<CalendarMonth> {
  const query = parseRecurringInput(calendarMonthQuery, input)
  const { month, today } = query
  const range = monthRange(month)
  const monthLastDay = addDays(range.endExclusive, -1)

  const [sumRows, rules, posted] = await Promise.all([
    // One grouped aggregate for the whole month (§8): live transactions
    // only — soft-deleted rows never count, and future-dated ones always do.
    // Explicit kinds (ADR-0018): income and expenses only, so a repayment
    // never inflates a day's spending; refunds subtract on their receipt day
    // through the shared spending rule.
    db
      .select({
        date: transactions.date,
        currency: transactions.currency,
        income: sql<
          number | null
        >`sum(${transactions.amountMinor}) filter (where ${transactions.kind} = 'income')::bigint`,
        expense: sql<
          number | null
        >`sum(${signedExpenseMinor}) filter (where ${isSpending})::bigint`,
        investment: sql<
          number | null
        >`sum(${signedExpenseMinor}) filter (where ${isContribution})::bigint`,
      })
      .from(transactions)
      .where(
        ownedFilter(
          transactions,
          scope,
          isNull(transactions.deletedAt),
          inArray(transactions.kind, ['income', 'expense']),
          gte(transactions.date, range.start),
          lt(transactions.date, range.endExclusive),
        ),
      )
      .groupBy(transactions.date, transactions.currency),
    repo.listRulesWithCategory(scope, { status: 'active' }),
    repo.listPostedOccurrences(scope, {
      start: range.start,
      endExclusive: range.endExclusive,
    }),
  ])
  const postedKeys = new Set(
    posted.map((row) => `${row.ruleId}|${row.dueDate}`),
  )

  const cells = new Map<string, DayCell>()
  for (const row of sumRows) {
    const cell = cellFor(cells, row.date)
    for (const kind of ['income', 'expense', 'investment'] as const) {
      const amountMinor = row[kind]
      if (amountMinor !== null)
        cell[kind].push({ currency: row.currency, amountMinor })
    }
  }

  // Projections: only days at or after today, end date respected inclusive.
  const firstProjected = range.start < today ? today : range.start
  for (const { rule, isInvestment } of rules) {
    const schedule: Schedule = {
      frequency: rule.frequency,
      startDate: rule.startDate,
    }
    for (const dueDate of clippedOccurrences(
      schedule,
      firstProjected,
      monthLastDay,
      rule.endDate,
    )) {
      // The ledger decides on TODAY: an occurrence whose transaction is
      // already posted is counted by the SQL sum instead — never both.
      if (dueDate === today && postedKeys.has(`${rule.id}|${dueDate}`)) {
        continue
      }
      const bucket = cellFor(cells, dueDate)[
        isInvestment ? 'investment' : rule.kind
      ]
      bucket.push({ currency: rule.currency, amountMinor: rule.amountMinor })
    }
  }

  const days: CalendarMonthDay[] = [...cells.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, cell]) => ({
      date,
      income: totalsByCurrency(cell.income),
      expense: totalsByCurrency(cell.expense),
      ...(cell.investment.length
        ? { investment: totalsByCurrency(cell.investment) }
        : {}),
    }))
  return { month, days }
}

/**
 * The day detail. Transactions come from the transactions repository (one
 * owned query for [date, date+1), trashed rows excluded); projections come
 * from the engine with the same posted-occurrence dedupe as the month grid.
 */
export async function calendarDay(
  scope: Scope,
  input: unknown,
): Promise<CalendarDay> {
  const query = parseRecurringInput(calendarDayQuery, input)
  const { date, today } = query

  const rows = await txnRepo.listRows(scope, {
    month: { start: date, endExclusive: addDays(date, 1) },
    limit: DAY_ENTRY_CAP,
  })
  // The day list's contract: income before expense, then creation order.
  rows.sort((a, b) => {
    const aIncome = a.transaction.kind === 'income'
    const bIncome = b.transaction.kind === 'income'
    if (aIncome !== bIncome) return aIncome ? -1 : 1
    const aCreated = a.transaction.createdAt.getTime()
    const bCreated = b.transaction.createdAt.getTime()
    if (aCreated !== bCreated) return aCreated < bCreated ? -1 : 1
    return byTitleThenId(
      { title: a.transaction.id, ruleId: a.transaction.id },
      { title: b.transaction.id, ruleId: b.transaction.id },
    )
  })
  // History keeps every kind: transfers (uncategorised repayments) and card
  // refunds are listed here even though the month totals leave transfers out.
  const entries: CalendarEntry[] = rows.map(
    ({ transaction, category, isContribution: contribution }) => ({
      isInvestment: contribution,
      source: 'transaction',
      kind: transaction.kind,
      // A refund shows as the negative amount it returns; a repayment keeps
      // its positive amount and names no category.
      amountMinor: transaction.isRefund
        ? -transaction.amountMinor
        : transaction.amountMinor,
      currency: transaction.currency,
      title: transaction.notes ?? category?.name ?? 'Card repayment',
      categoryId: transaction.categoryId,
      categoryName: category?.name ?? '',
      categoryColor: category?.color ?? '',
      categoryIcon: category?.icon ?? '',
      recurringRuleId: transaction.recurringRuleId,
      recurringOccurrenceId: transaction.recurringOccurrenceId,
      id: transaction.id,
    }),
  )

  // Projections: never for past days (the ledger decides); today only for
  // occurrences the ledger has not posted yet.
  if (date >= today) {
    const postedKeys = new Set(
      date === today
        ? (
            await repo.listPostedOccurrences(scope, {
              start: date,
              endExclusive: addDays(date, 1),
            })
          ).map((row) => `${row.ruleId}|${row.dueDate}`)
        : [],
    )
    const rules = await repo.listRulesWithCategory(scope, { status: 'active' })
    const projected: CalendarEntry[] = []
    for (const { rule, category, isInvestment } of rules) {
      const [dueDate] = clippedOccurrences(
        { frequency: rule.frequency, startDate: rule.startDate },
        date,
        date,
        rule.endDate,
      )
      if (dueDate === undefined) continue
      if (date === today && postedKeys.has(`${rule.id}|${date}`)) continue
      projected.push({
        source: 'projected',
        kind: rule.kind,
        isInvestment,
        amountMinor: rule.amountMinor,
        currency: rule.currency,
        title: rule.title,
        categoryId: rule.categoryId,
        categoryName: category?.name ?? '',
        categoryColor: category?.color ?? '',
        categoryIcon: category?.icon ?? '',
        recurringRuleId: rule.id,
        recurringOccurrenceId: null,
      })
    }
    projected.sort((a, b) =>
      byTitleThenId(
        { title: a.title, ruleId: a.recurringRuleId ?? '' },
        { title: b.title, ruleId: b.recurringRuleId ?? '' },
      ),
    )
    entries.push(...projected)
  }

  return { date, entries }
}
