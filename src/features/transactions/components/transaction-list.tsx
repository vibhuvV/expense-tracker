import { InvestmentBadge } from '../../../components/investment-badge'
import { getCategoryIcon } from '../../categories/client/appearance'
import { Repeat, Tag } from 'lucide-react'

import { formatDayHeading } from '../../../components/format'
import { useDateFormat } from '../../../hooks/use-date-format'
import { Money } from '../../../components/money'
import { formatMoney, sumMinor } from '../../../lib/money'
import type { TransactionDto } from '../schema'
import { useId } from 'react'

function CategoryIcon({ category }: Pick<TransactionDto, 'category'>) {
  const Icon = getCategoryIcon(category?.icon ?? '')?.Icon ?? Tag
  return (
    <span
      aria-hidden="true"
      className="grid size-9 shrink-0 place-items-center rounded-xl bg-base-200"
      style={category ? { backgroundColor: `${category.color}24` } : undefined}
    >
      <Icon className="size-4.5" />
    </span>
  )
}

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
    <div className="space-y-6">
      {groupByDay(items).map((group) => (
        <section
          key={group.date}
          aria-labelledby={`${id}-day-${group.date}`}
          className="surface overflow-hidden"
        >
          <header className="flex flex-wrap items-baseline justify-between gap-2 bg-base-200/60 px-4 py-3 sm:px-5">
            <h3 id={`${id}-day-${group.date}`} className="font-semibold">
              {formatDayHeading(group.date, today, style)}
            </h3>
            <span className="text-sm text-base-content/75 wrap-anywhere">
              Net{' '}
              <Money
                className="font-semibold text-base-content"
                value={formatMoney(group.totalMinor, group.currency)}
              />
            </span>
          </header>
          <div
            aria-hidden="true"
            className="transaction-columns hidden px-5 py-2 text-xs font-semibold text-base-content/70 lg:grid"
          >
            <span>Category</span>
            <span>Notes and tags</span>
            <span>Type</span>
            <span className="text-right">Amount</span>
          </div>
          <ul className="divide-y divide-base-300/60 border-t border-base-300/60">
            {group.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  disabled={disabled}
                  onClick={() => onOpen(item)}
                  className="transaction-columns grid w-full items-center gap-y-1 px-4 py-3.5 text-left transition-colors hover:bg-primary/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:px-5"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <CategoryIcon category={item.category} />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold wrap-anywhere">
                        {item.kind === 'transfer'
                          ? 'Card repayment'
                          : (item.category?.name ?? 'Uncategorised')}
                        {item.cardName && (
                          <span className="ml-1 text-xs text-base-content/70">
                            {item.kind === 'transfer' ? 'Cash & Bank → ' : ''}
                            {item.cardName}
                          </span>
                        )}
                      </span>
                      {item.reportingClassification === 'investment' && (
                        <InvestmentBadge />
                      )}
                      {item.isRecurring && (
                        <span className="flex items-center gap-1 text-xs text-primary">
                          <Repeat aria-hidden="true" className="size-3.5" />
                          Recurring
                        </span>
                      )}
                    </span>
                  </span>
                  <span
                    className={`col-span-2 row-start-2 min-w-0 space-y-1 pl-12 text-sm text-base-content/75 lg:col-auto lg:row-auto lg:pl-0 lg:block ${!item.notes && !item.tags.length ? 'hidden' : ''}`}
                  >
                    {item.notes && (
                      <span className="block truncate">{item.notes}</span>
                    )}
                    {item.tags.length > 0 && (
                      <span className="flex flex-wrap gap-1">
                        {item.tags.map((tag) => (
                          <span
                            key={tag}
                            className="max-w-full truncate rounded-md bg-base-200 px-2 py-0.5 text-xs"
                          >
                            {tag}
                          </span>
                        ))}
                      </span>
                    )}
                    {!item.notes && !item.tags.length && (
                      <span aria-hidden="true" className="hidden lg:inline">
                        —
                      </span>
                    )}
                  </span>
                  <span className="sr-only text-sm capitalize text-base-content/75 lg:not-sr-only">
                    {item.isRefund ? 'Refund' : item.kind}
                  </span>
                  <Money
                    value={`${item.kind === 'income' || item.isRefund ? '+' : '−'}${formatMoney(item.amountMinor, item.currency)}`}
                    className={`col-start-2 row-start-1 text-right font-semibold wrap-anywhere lg:col-auto lg:row-auto ${item.kind === 'income' || item.isRefund ? 'text-success' : ''}`}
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
