import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { MonthNav } from '../../../components/month-nav'
import { EmptyState } from '../../../components/empty-state'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import {
  formatDay,
  formatDayHeading,
  formatMonthHeading,
  monthOf,
} from '../../../components/format'
import { useFlash } from '../../../hooks/use-flash'
import { addDays, dayNumberOf, monthRange } from '../../../lib/dates'
import { formatMoney } from '../../../lib/money'
import { categoriesQuery } from '../../categories/client/queries'
import type { CategoryDto } from '../../categories/schema'
import { invalidateTransactions } from '../../transactions/client/queries'
import { invalidateRecurring, upcomingBillsQuery } from '../client/queries'
import type { MonthDay, RecurringRuleKind } from '../schema'
import { createRule } from '../server/functions'
import { RuleDialog, type RuleDialogHandle } from './rule-dialog'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
/** Chip budget per day cell; the day dialog lists everything. */
const CHIPS_PER_CELL = 2

interface CalendarPageProps {
  userId: string
  /** Server-provided today (route loader) — "Posts today" never guesses. */
  today: string
  /** The month being viewed (URL default applied by the route). */
  month: string
  onMonthChange: (month: string) => void
  /** AC6.4: opens the clicked bill's rule (the route navigates to /recurring). */
  onOpenRule: (ruleId: string) => void
}

/** What one clicked bill shows in the detail dialog. The month-grid DTO
 * carries no category snapshot, so those fields are optional here. */
type BillPeek = {
  ruleId: string
  title: string
  kind: RecurringRuleKind
  amountMinor: number
  currency: string
  dueDate: string
  categoryName?: string
  categoryColor?: string
  postsToday?: boolean
}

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

/** The small detail dialog behind AC6.4: the clicked bill and a jump to
 * its rule on the Recurring page (where it opens ready to edit). */
function BillPeekDialog({
  bill,
  today,
  onClose,
  onOpenRule,
}: {
  bill: BillPeek
  today: string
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
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm">
          <span className="badge badge-outline badge-xs capitalize">
            {bill.kind}
          </span>
          {bill.postsToday && (
            <span className="badge badge-success badge-xs">Posts today</span>
          )}
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <div className="space-y-0.5">
            <dt className="text-xs text-base-content/60 uppercase">Amount</dt>
            <dd>
              <Money
                value={formatMoney(bill.amountMinor, bill.currency)}
                className="font-semibold"
              />
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-xs text-base-content/60 uppercase">Due date</dt>
            <dd className="tabular-nums">{formatDay(bill.dueDate)}</dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-xs text-base-content/60 uppercase">Category</dt>
            <dd className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                style={{ backgroundColor: bill.categoryColor || undefined }}
                className="size-2.5 rounded-full ring-1 ring-base-content/20"
              />
              {bill.categoryName ?? (
                <span className="text-base-content/60">Unknown</span>
              )}
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-xs text-base-content/60 uppercase">When</dt>
            <dd>
              {bill.postsToday
                ? 'Posts today'
                : formatDayHeading(bill.dueDate, today)}
            </dd>
          </div>
        </dl>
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

/** One calendar day's bills (AC6.4: tapping a day opens its bills, tapping
 * a bill opens its rule). */
function DayDialog({
  day,
  onClose,
  onSelectBill,
}: {
  day: MonthDay
  onClose: () => void
  onSelectBill: (bill: BillPeek) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useModal(true, ref)
  return (
    <dialog
      ref={ref}
      className="modal modal-bottom sm:modal-middle"
      aria-labelledby={`day-dialog-${day.date}`}
      onClose={onClose}
    >
      <div className="modal-box">
        <h2 id={`day-dialog-${day.date}`} className="text-lg font-semibold">
          Bills on {formatDay(day.date)}
        </h2>
        <ul className="mt-4 divide-y divide-base-300">
          {day.occurrences.map((occurrence) => (
            <li key={`${occurrence.ruleId}-${occurrence.title}`}>
              <button
                type="button"
                aria-haspopup="dialog"
                className="flex w-full items-center justify-between gap-3 rounded-field px-2 py-2.5 text-left transition-colors hover:bg-base-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                onClick={() => {
                  onClose()
                  onSelectBill({
                    ...occurrence,
                    dueDate: day.date,
                    categoryName: undefined,
                  })
                }}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">
                    {occurrence.title}
                  </span>
                  <span className="badge badge-outline badge-xs capitalize">
                    {occurrence.kind}
                  </span>
                </span>
                <Money
                  value={`${occurrence.kind === 'income' ? '+' : ''}${formatMoney(
                    occurrence.amountMinor,
                    occurrence.currency,
                  )}`}
                  className={`shrink-0 text-sm font-medium ${
                    occurrence.kind === 'income' ? 'text-success' : ''
                  }`}
                />
              </button>
            </li>
          ))}
        </ul>
        <div className="modal-action mt-4">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <form method="dialog" className="modal-backdrop">
        <button aria-label="Close day">close</button>
      </form>
    </dialog>
  )
}

/**
 * The upcoming-bills calendar (AC6.1–AC6.5): a chronological next-30-days
 * list with the period total, and a month grid driven by ?month= in the
 * URL. Clicking a bill opens its rule (AC6.4); with no active rules the
 * page explains rules and offers "Create a rule" (AC6.5).
 */
export function CalendarPage({
  userId,
  today,
  month,
  onMonthChange,
  onOpenRule,
}: CalendarPageProps) {
  const client = useQueryClient()
  const dialog = useRef<RuleDialogHandle>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [flashMessage, flash] = useFlash()
  const [peek, setPeek] = useState<BillPeek | null>(null)
  const [selectedDay, setSelectedDay] = useState<MonthDay | null>(null)

  const query = useQuery(upcomingBillsQuery(userId, month))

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

  // The 30-day window shows ALL upcoming days; the grid only carries days
  // with occurrences, so build the full cell list from the month range.
  const range = monthRange(month)
  const daysInMonth = dayNumberOf(range.endExclusive) - dayNumberOf(range.start)
  const firstWeekday = dayNumberOf(range.start) % 7 // 0 = Monday (ISO week)
  const byDate = new Map(
    (query.data?.monthGrid.days ?? []).map((day) => [day.date, day]),
  )
  const cells: Array<{ date: string; day: MonthDay } | null> = []
  for (let index = 0; index < firstWeekday; index += 1) cells.push(null)
  for (let index = 0; index < daysInMonth; index += 1) {
    const date = addDays(range.start, index)
    cells.push({
      date,
      day: byDate.get(date) ?? { date, occurrences: [], totals: [] },
    })
  }

  const perCurrency = (
    totals: Array<{ currency: string; amountMinor: number }>,
  ) =>
    totals
      .map((total) => formatMoney(total.amountMinor, total.currency))
      .join(' + ')

  return (
    <>
      <PageHeader
        title="Calendar"
        description="What posts next — bills and income due in the coming days."
        actions={
          <button
            type="button"
            className="btn btn-primary btn-sm"
            aria-haspopup="dialog"
            onClick={() => dialog.current?.openCreate()}
          >
            <Plus aria-hidden="true" className="size-4" />
            Create a rule
          </button>
        }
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

      {query.isPending && (
        <div role="status">
          <span className="sr-only">Loading upcoming bills…</span>
          <SkeletonList rows={5} />
        </div>
      )}

      {query.isError && (
        <div className="alert alert-error flex flex-wrap justify-between text-sm">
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

      {query.data && query.data.items.length === 0 && (
        // AC6.5: no active rules — explain what the calendar would show.
        <EmptyState
          icon={CalendarDays}
          title="No upcoming bills"
          body="Rules that post transactions automatically show up here — the next 30 days at a glance, plus a month grid. Create your first rule to start the calendar."
          action={
            <button
              type="button"
              className="btn btn-primary btn-sm"
              aria-haspopup="dialog"
              onClick={() => dialog.current?.openCreate()}
            >
              Create a rule
            </button>
          }
        />
      )}

      {query.data && query.data.items.length > 0 && (
        <div className="space-y-8">
          <section aria-label="Next 30 days">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold">Next 30 days</h2>
              <p className="text-sm text-base-content/70 tabular-nums">
                Total{' '}
                <Money
                  value={perCurrency(query.data.next30DaysTotals)}
                  className="font-medium"
                />{' '}
                due by {formatDay(addDays(today, 29))}
              </p>
            </div>
            <ul className="mt-2 divide-y divide-base-300">
              {query.data.items.map((bill) => (
                <li key={`${bill.ruleId}-${bill.dueDate}`}>
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    className="flex w-full items-center gap-3 rounded-field px-2 py-2.5 text-left transition-colors hover:bg-base-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    onClick={() => setPeek(bill)}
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
                        {bill.title}
                      </span>
                      <span className="block truncate text-xs text-base-content/60">
                        {bill.categoryName ? `${bill.categoryName} · ` : ''}
                        {formatDayHeading(bill.dueDate, today)}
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
          </section>

          <section aria-label={`${formatMonthHeading(month)} bills`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">
                {formatMonthHeading(month)}
              </h2>
              <p className="text-sm text-base-content/70 tabular-nums">
                Month total{' '}
                <Money
                  value={perCurrency(query.data.monthGrid.totals)}
                  className="font-medium"
                />
              </p>
            </div>
            <div className="mt-2">
              <MonthNav
                month={month}
                currentMonth={monthOf(today)}
                onChange={onMonthChange}
              />
            </div>
            <div
              aria-hidden="true"
              className="mt-2 grid grid-cols-7 gap-1 text-center text-[10px] text-base-content/60"
            >
              {WEEKDAYS.map((weekday) => (
                <div key={weekday}>{weekday}</div>
              ))}
            </div>
            <div className="mt-1 grid grid-cols-7 gap-1">
              {cells.map((cell, index) =>
                cell === null ? (
                  <div key={`pad-${index}`} aria-hidden="true" />
                ) : cell.day.occurrences.length === 0 ? (
                  <div
                    key={cell.date}
                    aria-hidden="true"
                    className="min-h-14 rounded-field border border-base-300/60 p-1 text-xs text-base-content/50 tabular-nums sm:min-h-16"
                  >
                    {Number(cell.date.slice(8, 10))}
                  </div>
                ) : (
                  <button
                    key={cell.date}
                    type="button"
                    aria-haspopup="dialog"
                    aria-current={cell.date === today ? 'date' : undefined}
                    aria-label={`${formatDay(cell.date)}${
                      cell.date === today ? ', today' : ''
                    }: ${cell.day.occurrences.length} ${
                      cell.day.occurrences.length === 1 ? 'bill' : 'bills'
                    } due, total ${perCurrency(cell.day.totals)}`}
                    className={`min-h-14 rounded-field border p-1 text-left text-xs tabular-nums transition-colors hover:bg-base-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-16 ${
                      cell.date === today
                        ? 'border-primary bg-primary/10'
                        : 'border-base-300'
                    }`}
                    onClick={() => setSelectedDay(cell.day)}
                  >
                    <span
                      className={`${
                        cell.date === today ? 'font-semibold text-primary' : ''
                      }`}
                    >
                      {Number(cell.date.slice(8, 10))}
                    </span>
                    <span className="mt-0.5 flex flex-col gap-0.5">
                      {cell.day.occurrences
                        .slice(0, CHIPS_PER_CELL)
                        .map((occurrence) => (
                          <span
                            key={occurrence.ruleId}
                            className={`truncate rounded-sm px-0.5 text-[10px] ${
                              occurrence.kind === 'income'
                                ? 'bg-success/15 text-success'
                                : 'bg-base-200'
                            }`}
                          >
                            {occurrence.kind === 'income' ? '+' : ''}
                            {formatMoney(
                              occurrence.amountMinor,
                              occurrence.currency,
                            )}
                          </span>
                        ))}
                      {cell.day.occurrences.length > CHIPS_PER_CELL && (
                        <span className="text-[10px] text-base-content/60">
                          +{cell.day.occurrences.length - CHIPS_PER_CELL} more
                        </span>
                      )}
                    </span>
                  </button>
                ),
              )}
            </div>
          </section>
        </div>
      )}

      <RuleDialog
        ref={dialog}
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
            `Rule created — first due ${formatDay(created.nextDueDate ?? created.startDate)}.`,
          )
        }}
      />

      {selectedDay && (
        <DayDialog
          day={selectedDay}
          onClose={() => setSelectedDay(null)}
          onSelectBill={(bill) => setPeek(bill)}
        />
      )}

      {peek && (
        <BillPeekDialog
          bill={peek}
          today={today}
          onClose={() => setPeek(null)}
          onOpenRule={onOpenRule}
        />
      )}
    </>
  )
}
