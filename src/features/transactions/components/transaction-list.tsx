import { Repeat } from 'lucide-react'

import { formatDayHeading } from '../../../components/format'
import { useDateFormat } from '../../../hooks/use-date-format'
import { Money } from '../../../components/money'
import { formatMoney, sumMinor } from '../../../lib/money'
import type { TransactionDto } from '../schema'
import { useId } from 'react'

interface TransactionListProps {
  items: TransactionDto[]
  /** The server-provided "today", for the Today/Yesterday day headings. */
  today: string
  onOpen: (transaction: TransactionDto) => void
  disabled?: boolean
}

interface DayGroup {
  date: string
  items: TransactionDto[]
  /** Net of the day: income adds, expense subtracts (one currency only). */
  totalMinor: number
  currency: string
}

/** Income renders as +₹…; the signed value also feeds the day total. */
function signedMinor(transaction: TransactionDto): number {
  return transaction.kind === 'income'
    ? transaction.amountMinor
    : -transaction.amountMinor
}

/**
 * Groups the newest-first list into consecutive calendar days (AC3.2). The
 * server is single-currency in iteration 1, so summing within a group is
 * safe; sumMinor guards every addition.
 */
export function groupByDay(items: TransactionDto[]): DayGroup[] {
  const groups: DayGroup[] = []
  for (const item of items) {
    const last = groups.at(-1)
    if (last && last.date === item.date) {
      last.items.push(item)
      last.totalMinor = sumMinor(last.totalMinor, signedMinor(item))
    } else {
      groups.push({
        date: item.date,
        items: [item],
        totalMinor: signedMinor(item),
        currency: item.currency,
      })
    }
  }
  return groups
}

export function TransactionList({
  items,
  today,
  onOpen,
  disabled,
}: TransactionListProps) {
  const id = useId()
  const style = useDateFormat()
  return (
    <div className="space-y-5">
      {groupByDay(items).map((group) => (
        <section key={group.date} aria-labelledby={`${id}-day-${group.date}`}>
          <div className="flex items-baseline justify-between gap-3 px-1">
            <h3
              id={`${id}-day-${group.date}`}
              className="text-sm font-semibold text-base-content/70"
            >
              {formatDayHeading(group.date, today, style)}
            </h3>
            <Money
              value={formatMoney(group.totalMinor, group.currency)}
              className="text-sm text-base-content/60"
            />
          </div>
          <ul className="mt-1 divide-y divide-base-300">
            {group.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  disabled={disabled}
                  onClick={() => onOpen(item)}
                  className="flex w-full items-start justify-between gap-3 rounded-field px-2 py-2.5 text-left transition-colors hover:bg-base-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          style={{
                            backgroundColor:
                              item.category?.color ?? 'transparent',
                          }}
                          className="size-2.5 shrink-0 rounded-full ring-1 ring-base-content/20"
                        />
                        <span className="truncate text-sm font-medium">
                          {item.category?.name ?? 'Uncategorised'}
                        </span>
                      </span>
                      {item.isRecurring && (
                        <span className="badge badge-secondary badge-xs gap-0.5">
                          <Repeat aria-hidden="true" className="size-3" />
                          Recurring
                        </span>
                      )}
                      {item.tags.map((tag) => (
                        <span
                          key={tag}
                          className="badge badge-ghost badge-xs max-w-24 truncate"
                        >
                          {tag}
                        </span>
                      ))}
                    </span>
                    {item.notes && (
                      <span className="truncate text-xs text-base-content/60">
                        {item.notes}
                      </span>
                    )}
                  </span>
                  <Money
                    value={`${
                      item.kind === 'income' ? '+' : ''
                    }${formatMoney(item.amountMinor, item.currency)}`}
                    className={`shrink-0 text-sm font-medium ${
                      item.kind === 'income' ? 'text-success' : ''
                    }`}
                  />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
