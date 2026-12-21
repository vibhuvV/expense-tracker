import { InvestmentBadge } from '../../../components/investment-badge'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Repeat } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { MonthNav } from '../../../components/month-nav'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import { Modal } from '../../../components/modal'
import { Money } from '../../../components/money'
import { compactMoney } from '../../../components/compact-money'
import {
  formatDay,
  formatDayHeading,
  formatMonthHeading,
  monthOf,
} from '../../../components/format'
import { useDateFormat } from '../../../hooks/use-date-format'
import { useFlash } from '../../../hooks/use-flash'
import { addDays, dayNumberOf, monthRange } from '../../../lib/dates'
import { formatMoney, sumMinor } from '../../../lib/money'
import { getCategoryIcon } from '../../categories/client/appearance'
import { categoriesQuery } from '../../categories/client/queries'
import type { CategoryDto } from '../../categories/schema'
import { invalidateTransactions } from '../../transactions/client/queries'
import type { CurrencyTotal } from '../schema'
import {
  calendarDayQuery,
  calendarMonthQuery,
  invalidateRecurring,
  recurringRulesQuery,
  upcomingBillsQuery,
} from '../client/queries'
import { createRule } from '../server/functions'
import { RuleDialog, type RuleDialogHandle } from './rule-dialog'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

/** The one clicked bill shows in the peek dialog (AC6.4: jump to its rule). */
type BillPeek = { ruleId: string; title: string }

function useModal(
  open: boolean,
  ref: React.RefObject<HTMLDialogElement | null>,
) {
  // Open/close on prop transitions, never during render — this component
  // also renders on the server, where showModal cannot exist.
  const wasOpen = useRef(false)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !wasOpen.current) {
      wasOpen.current = true
      dialog.showModal()
    } else if (!open && wasOpen.current) {
      wasOpen.current = false
      dialog.close()
    }
  }, [open, ref])
}

/** Joins per-currency totals ('₹4,000.00 + $12.00') for a compact read. */
function perCurrency(totals: CurrencyTotal[]): string {
  return totals
    .map((total) => formatMoney(total.amountMinor, total.currency))
    .join(' + ')
}

/**
 * Transactions first (income before expense), then projections (income
 * before expense) — the day detail reads as "what really posted" above
 * "what is still scheduled".
 */
function entryRank(entry: {
  source: 'transaction' | 'projected'
  kind: 'income' | 'expense' | 'transfer'
}): number {
  if (entry.source === 'transaction') return entry.kind === 'income' ? 0 : 1
  return entry.kind === 'income' ? 2 : 3
}

/** The small detail dialog behind AC6.4: the clicked bill and a jump to
 * its rule on the Recurring page (where it opens ready to edit). */
function BillPeekDialog({
  bill,
  onClose,
  onOpenRule,
}: {
  bill: BillPeek
  onClose: () => void
  onOpenRule: (ruleId: string) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useModal(true, ref)
  return (
    <dialog
      ref={ref}
      className="modal modal-bottom sm:modal-middle"
      aria-labelledby={`bill-peek-${bill.ruleId}`}
      onClose={onClose}
    >
      <div className="modal-box">
        <h2 id={`bill-peek-${bill.ruleId}`} className="text-lg font-semibold">
          {bill.title}
        </h2>
        <p className="mt-4 text-sm text-base-content/70">
          Open this bill's rule to review or change its schedule — the calendar
          picks the change up on its next look.
        </p>
        <div className="modal-action mt-6 flex-wrap">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onClose()
              onOpenRule(bill.ruleId)
            }}
          >
            Open in Recurring
          </button>
        </div>
      </div>
      <form method="dialog" className="modal-backdrop">
        <button aria-label="Close details">close</button>
      </form>
    </dialog>
  )
}

/**
 * The day-detail dialog (owner redesign): every entry of one day —
 * posted transactions first (income before expense), then projected
 * occurrences, each visibly labelled "Upcoming" with its recurring chip.
 * The header carries the full day (in the user's date style) and the
 * day's per-currency totals.
 */
function DayDetailDialog({
  userId,
  date,
  today,
  onClose,
}: {
  userId: string
  date: string
  today: string
  onClose: () => void
}) {
  const style = useDateFormat()
  const dialogRef = useRef<HTMLDialogElement>(null)
  useModal(true, dialogRef)
  const query = useQuery(calendarDayQuery(userId, date))
  // The owner's order: transactions (income first), then projections.
  const entries = [...(query.data?.entries ?? [])].sort(
    (left, right) => entryRank(left) - entryRank(right),
  )

  // Per-currency day totals, computed from the entries themselves (the
  // day DTO carries none) — sumMinor guards every addition.
  const totals = new Map<
    string,
    { incomeMinor: number; expenseMinor: number; investmentMinor?: number }
  >()
  for (const entry of entries) {
    if (entry.kind === 'transfer') continue
    const bucket = totals.get(entry.currency) ?? {
      incomeMinor: 0,
      expenseMinor: 0,
    }
    if (entry.kind === 'income') {
      bucket.incomeMinor = sumMinor(bucket.incomeMinor, entry.amountMinor)
    } else if (entry.isInvestment) {
      bucket.investmentMinor = sumMinor(
        bucket.investmentMinor ?? 0,
        entry.amountMinor,
      )
    } else {
      bucket.expenseMinor = sumMinor(bucket.expenseMinor, entry.amountMinor)
    }
    totals.set(entry.currency, bucket)
  }

  return (
    <Modal
      dialogRef={dialogRef}
      className="modal-bottom sm:modal-middle"
      onClose={onClose}
      title={formatDayHeading(date, today, style)}
      footer={
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
      }
    >
      {[...totals].map(([currency, bucket]) => (
        <p key={currency} className="text-sm text-base-content/70 tabular-nums">
          Income{' '}
          <Money
            value={formatMoney(bucket.incomeMinor, currency)}
            className="font-medium text-success"
          />{' '}
          · expenses{' '}
          <Money
            value={formatMoney(bucket.expenseMinor, currency)}
            className="font-medium"
          />
          {bucket.investmentMinor !== undefined && (
            <>
              {' '}
              · investments{' '}
              <Money
                value={formatMoney(bucket.investmentMinor, currency)}
                className="font-medium text-primary"
              />
            </>
          )}
        </p>
      ))}

      {query.isPending && (
        <div role="status" className="mt-4">
          <span className="sr-only">Loading the day's entries…</span>
          <SkeletonList rows={3} />
        </div>
      )}
      {query.isError && (
        <div className="mt-4 alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">{query.error.message}</p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </div>
      )}
      {query.data && entries.length === 0 && (
        <p className="mt-4 text-sm text-base-content/60">
          Nothing recorded on this day.
        </p>
      )}

      {entries.length > 0 && (
        <ul className="mt-4 divide-y divide-base-300">
          {entries.map((entry, index) => {
            const appearance = getCategoryIcon(entry.categoryIcon)
            const Icon = appearance?.Icon
            const isProjected = entry.source === 'projected'
            return (
              // The DTO orders entries; a stable index key keeps rerenders
              // simple for rows without a transaction id (projections).
              <li
                key={
                  entry.id ?? `${entry.recurringRuleId ?? entry.title}-${index}`
                }
                className="flex items-center justify-between gap-3 py-2.5"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: entry.categoryColor }}
                    className="size-2.5 shrink-0 rounded-full ring-1 ring-base-content/20"
                  />
                  {Icon && (
                    <Icon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-base-content/60"
                    />
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">
                      {entry.title}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1">
                      <span className="badge badge-outline badge-xs capitalize">
                        {entry.kind}
                      </span>
                      {entry.isInvestment && <InvestmentBadge />}
                      {entry.recurringRuleId && !isProjected && (
                        <span className="badge badge-secondary badge-xs gap-0.5">
                          <Repeat aria-hidden="true" className="size-3" />
                          Recurring
                        </span>
                      )}
                      {isProjected && (
                        <span className="badge badge-warning badge-outline badge-xs">
                          Upcoming
                        </span>
                      )}
                    </span>
                  </span>
                </span>
                <Money
                  value={`${
                    entry.kind === 'income' ? '+' : ''
                  }${formatMoney(entry.amountMinor, entry.currency)}`}
                  className={`shrink-0 text-sm font-medium ${
                    entry.kind === 'income' ? 'text-success' : ''
                  }`}
                />
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}

/**
 * The calendar page (owner redesign; AC6.1–AC6.5): a polished month grid —
 * hairline grid lines, stable six rows, adjacent-month days dimmed, today
 * highlighted, and each day's income/expense stacked and colour-coded —
 * with a day-detail dialog, and the next-30-days list below it. The grid
 * always renders (an empty month is just an empty grid); the AC6.5
 * explainer shrinks to a slim banner above the grid only while the user
 * has no rules at all. Rule creation lives on /recurring — the page keeps
 * only that banner's inline dialog for brand-new users.
 */
export function CalendarPage({
  userId,
  today,
  month,
  onMonthChange,
  onOpenRule,
}: {
  userId: string
  /** Server-provided today (route loader) — "Posts today" never guesses. */
  today: string
  /** The month being viewed (URL default applied by the route). */
  month: string
  onMonthChange: (month: string) => void
  /** AC6.4: opens the clicked bill's rule (the route navigates to /recurring). */
  onOpenRule: (ruleId: string) => void
}) {
  const client = useQueryClient()
  const style = useDateFormat()
  const dialog = useRef<RuleDialogHandle>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [flashMessage, flash] = useFlash()
  const [peek, setPeek] = useState<BillPeek | null>(null)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)

  const calendar = useQuery(calendarMonthQuery(userId, month))
  // The 30-day window always starts at the server's today, so it does NOT
  // depend on the viewed month — query it without one.
  const upcoming = useQuery(upcomingBillsQuery(userId))
  // AC6.5 banner signal: the status filter is deliberately ABSENT — the
  // DTO's total is the unfiltered count, so the banner ("no rules at all")
  // hides for a paused-only or cancelled-only user exactly as amended.
  const rules = useQuery(recurringRulesQuery(userId, {}))

  // Active categories for the create-rule dialog's picker — loaded only
  // while it is open, exactly like the transactions page.
  const expenseQuery = useQuery({
    ...categoriesQuery(userId, { kind: 'expense', includeArchived: false }),
    enabled: dialogOpen,
  })
  const incomeQuery = useQuery({
    ...categoriesQuery(userId, { kind: 'income', includeArchived: false }),
    enabled: dialogOpen,
  })
  const categories: Record<'expense' | 'income', CategoryDto[]> = {
    expense: expenseQuery.data ?? [],
    income: incomeQuery.data ?? [],
  }
  const categoriesPending = expenseQuery.isPending || incomeQuery.isPending
  const categoriesError =
    expenseQuery.error?.message ?? incomeQuery.error?.message

  // Six stable rows × seven columns (owner redesign): days from the
  // adjacent months pad the edges — dimmed numbers, no interaction, no
  // data (the DTO only covers the viewed month).
  const range = monthRange(month)
  const daysInMonth = dayNumberOf(range.endExclusive) - dayNumberOf(range.start)
  const leading = dayNumberOf(range.start) % 7 // 0 = Monday (ISO week)
  const byDate = new Map(
    (calendar.data?.days ?? []).map((day) => [day.date, day]),
  )
  const cells: Array<{
    date: string
    outside: boolean
    income: CurrencyTotal[]
    expense: CurrencyTotal[]
    investment: CurrencyTotal[]
  }> = []
  for (let index = 0; index < 42; index += 1) {
    const date = addDays(range.start, index - leading)
    const day = byDate.get(date)
    cells.push({
      date,
      outside: index < leading || index >= leading + daysInMonth,
      income: day?.income ?? [],
      expense: day?.expense ?? [],
      investment: day?.investment ?? [],
    })
  }

  const upcomingItems = upcoming.data?.items ?? []
  // AC6.2 in the grid: when any rule posts today, TODAY's cell carries a
  // small marker too (the 30-day list below keeps the full badge).
  const postsToday = upcomingItems.some((bill) => bill.postsToday)
  const showRulesBanner = rules.data?.total === 0

  return (
    <>
      <PageHeader
        title="Calendar"
        description="What came in and went out, day by day — with what posts next."
      />

      <p role="status" className="sr-only" aria-live="polite">
        {flashMessage}
      </p>
      {flashMessage && (
        <div
          aria-hidden="true"
          className="alert alert-success fixed bottom-24 left-1/2 z-40 w-fit max-w-[calc(100dvw-2rem)] -translate-x-1/2 px-4 py-2 text-sm shadow-lg md:bottom-10"
        >
          {flashMessage}
        </div>
      )}

      <div className="space-y-6">
        <section aria-label={formatMonthHeading(month)}>
          {showRulesBanner && (
            // AC6.5, slim: one line + the first-rule CTA. The grid stays
            // on screen underneath — full-page empty states are gone.
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-box border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
              <p className="text-base-content/80">
                No recurring rules yet — scheduled posts would fill this
                calendar in.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                aria-haspopup="dialog"
                onClick={() => dialog.current?.openCreate()}
              >
                <Plus aria-hidden="true" className="size-4" />
                Create a rule
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">
              {formatMonthHeading(month)}
            </h2>
            <MonthNav
              month={month}
              currentMonth={monthOf(today)}
              onChange={onMonthChange}
            />
          </div>

          {calendar.isPending && (
            <div role="status" className="mt-2">
              <span className="sr-only">Loading the calendar…</span>
              <SkeletonList rows={3} />
            </div>
          )}
          {calendar.isError && (
            <div className="mt-2 alert alert-error flex flex-wrap justify-between text-sm">
              <p role="alert">{calendar.error.message}</p>
              <button
                type="button"
                className="btn btn-sm"
                disabled={calendar.isFetching}
                onClick={() => void calendar.refetch()}
              >
                Try again
              </button>
            </div>
          )}

          {calendar.isSuccess && (
            <div className="mt-2 overflow-hidden rounded-box border border-base-300">
              <div
                aria-hidden="true"
                className="grid grid-cols-7 gap-px border-b border-base-300 bg-base-300 text-center text-[10px] text-base-content/60 sm:text-xs"
              >
                {WEEKDAYS.map((weekday) => (
                  <div key={weekday} className="bg-base-200/60 py-1.5">
                    {weekday}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-px bg-base-300">
                {cells.map((cell) => {
                  const isToday = cell.date === today
                  const hiddenAmounts = [
                    cell.income,
                    cell.expense,
                    cell.investment,
                  ].reduce(
                    (count, amounts) => count + Math.max(0, amounts.length - 1),
                    0,
                  )
                  const hasData =
                    cell.income.length > 0 ||
                    cell.expense.length > 0 ||
                    cell.investment.length > 0
                  if (cell.outside) {
                    return (
                      <div
                        key={cell.date}
                        aria-hidden="true"
                        className="min-h-14 bg-base-200/40 p-1 text-xs text-base-content/30 sm:min-h-20 sm:p-1.5 sm:text-sm"
                      >
                        {Number(cell.date.slice(8, 10))}
                      </div>
                    )
                  }
                  const numberClasses = `text-xs sm:text-sm tabular-nums ${
                    isToday ? 'font-bold text-primary' : 'text-base-content/50'
                  }`
                  return (
                    <div
                      key={cell.date}
                      className={`min-h-14 sm:min-h-20 ${
                        isToday ? 'bg-primary/10' : 'bg-base-100'
                      }`}
                    >
                      {hasData ? (
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          aria-current={isToday ? 'date' : undefined}
                          onClick={() => setSelectedDate(cell.date)}
                          aria-label={`${formatDayHeading(cell.date, today, style)}: ${
                            cell.income.length > 0
                              ? `income ${perCurrency(cell.income)}`
                              : 'no income'
                          }, ${
                            cell.expense.length > 0
                              ? `expenses ${perCurrency(cell.expense)}`
                              : 'no expenses'
                          }${cell.investment.length > 0 ? ', investments ' + perCurrency(cell.investment) : ''}${isToday && postsToday ? ', posts today' : ''}`}
                          className={`relative flex h-full w-full flex-col items-start gap-0.5 p-1 text-left transition-colors hover:bg-base-200 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:p-1.5`}
                        >
                          {isToday && postsToday && (
                            // AC6.2 in the grid: a tiny success dot marks
                            // that a rule posts today (full badge lives in
                            // the 30-day list below).
                            <span
                              aria-hidden="true"
                              title="A rule posts today"
                              className="absolute top-1 right-1 size-1.5 rounded-full bg-success sm:size-2"
                            />
                          )}
                          <span className={numberClasses}>
                            {Number(cell.date.slice(8, 10))}
                          </span>
                          <span className="flex w-full flex-col gap-0.5 overflow-hidden">
                            {cell.income.slice(0, 1).map((total) => (
                              <Money
                                key={`in-${total.currency}`}
                                value={`+${compactMoney(total.amountMinor, total.currency)}`}
                                className="truncate text-[10px] leading-tight font-medium text-success sm:text-xs"
                              />
                            ))}
                            {cell.expense.slice(0, 1).map((total) => (
                              <Money
                                key={`out-${total.currency}`}
                                value={compactMoney(
                                  total.amountMinor,
                                  total.currency,
                                )}
                                className="truncate text-[10px] leading-tight font-medium text-error sm:text-xs"
                              />
                            ))}
                            {cell.investment.slice(0, 1).map((total) => (
                              <Money
                                key={`investment-${total.currency}`}
                                value={compactMoney(
                                  total.amountMinor,
                                  total.currency,
                                )}
                                className="truncate text-[10px] leading-tight font-medium text-primary sm:text-xs"
                              />
                            ))}
                            {hiddenAmounts > 0 && (
                              <span className="text-[10px] leading-tight text-base-content/50">
                                +{hiddenAmounts}
                              </span>
                            )}
                          </span>
                        </button>
                      ) : (
                        <div
                          aria-hidden="true"
                          className={`h-full w-full p-1 sm:p-1.5 ${isToday ? '' : 'text-base-content/40'}`}
                        >
                          <span className={numberClasses}>
                            {Number(cell.date.slice(8, 10))}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </section>

        <section aria-label="Next 30 days">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold">Next 30 days</h2>
            {upcoming.data && upcomingItems.length > 0 && (
              <p className="text-sm text-base-content/70 tabular-nums">
                Total{' '}
                <Money
                  value={perCurrency(upcoming.data.next30DaysTotals)}
                  className="font-medium"
                />{' '}
                due by {formatDay(addDays(today, 29), style)}
              </p>
            )}
          </div>

          {upcoming.isPending && (
            <div role="status" className="mt-2">
              <span className="sr-only">Loading upcoming bills…</span>
              <SkeletonList rows={3} />
            </div>
          )}
          {upcoming.isError && (
            <div className="mt-2 alert alert-error flex flex-wrap justify-between text-sm">
              <p role="alert">{upcoming.error.message}</p>
              <button
                type="button"
                className="btn btn-sm"
                disabled={upcoming.isFetching}
                onClick={() => void upcoming.refetch()}
              >
                Try again
              </button>
            </div>
          )}
          {upcoming.isSuccess && upcomingItems.length === 0 && (
            // AC6.2 with nothing scheduled: say so quietly, not as a
            // page-level empty state (the grid above still carries data).
            <>
              <h3 className="mt-2 text-base font-medium">No upcoming bills</h3>
              <p className="mt-1 text-sm text-base-content/60">
                Nothing posts in the next 30 days. Create a rule on the
                Recurring page to schedule one.
              </p>
            </>
          )}

          {upcomingItems.length > 0 && (
            <ul className="mt-2 divide-y divide-base-300">
              {upcomingItems.map((bill) => (
                <li key={`${bill.ruleId}-${bill.dueDate}`}>
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    className="flex w-full items-center gap-3 rounded-field px-2 py-2.5 text-left transition-colors hover:bg-base-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    onClick={() =>
                      setPeek({ ruleId: bill.ruleId, title: bill.title })
                    }
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        backgroundColor: bill.categoryColor || undefined,
                      }}
                      className="size-2.5 shrink-0 rounded-full ring-1 ring-base-content/20"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {bill.title} {bill.isInvestment && <InvestmentBadge />}
                      </span>
                      <span className="block truncate text-xs text-base-content/60">
                        {bill.categoryName ? `${bill.categoryName} · ` : ''}
                        {formatDayHeading(bill.dueDate, today, style)}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      {bill.postsToday ? (
                        // AC6.2: the bill posts on today's page load.
                        <span className="badge badge-success badge-sm">
                          Posts today
                        </span>
                      ) : (
                        <span className="text-xs text-base-content/60 tabular-nums">
                          In {bill.daysUntil}{' '}
                          {bill.daysUntil === 1 ? 'day' : 'days'}
                        </span>
                      )}
                      <Money
                        value={`${
                          bill.kind === 'income' ? '+' : ''
                        }${formatMoney(bill.amountMinor, bill.currency)}`}
                        className={`block text-sm font-medium ${
                          bill.kind === 'income' ? 'text-success' : ''
                        }`}
                      />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <RuleDialog
        ref={dialog}
        userId={userId}
        today={today}
        onOpenChange={setDialogOpen}
        categories={categories}
        categoriesPending={categoriesPending}
        categoriesError={categoriesError}
        onCategoriesRetry={() => {
          void expenseQuery.refetch()
          void incomeQuery.refetch()
        }}
        onCreate={async (value) => {
          const created = await createRule({ data: value })
          await Promise.all([
            invalidateRecurring(client, userId),
            invalidateTransactions(client, userId),
          ])
          flash(
            `Rule created — first due ${formatDay(
              created.nextDueDate ?? created.startDate,
              style,
            )}.`,
          )
        }}
      />

      {selectedDate && (
        <DayDetailDialog
          userId={userId}
          date={selectedDate}
          today={today}
          onClose={() => setSelectedDate(null)}
        />
      )}

      {peek && (
        <BillPeekDialog
          bill={peek}
          onClose={() => setPeek(null)}
          onOpenRule={onOpenRule}
        />
      )}
    </>
  )
}
