import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import { Archive, CreditCard, Landmark, Undo2 } from 'lucide-react'
import { useId } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import { formatDay } from '../../../components/format'
import { Money } from '../../../components/money'
import { TooltipButton } from '../../../components/tooltip-button'
import { useFlash } from '../../../hooks/use-flash'
import { formatMoney } from '../../../lib/money'
import type { DateFormat } from '../../auth/contracts'
import { readTransactionError } from '../../transactions/client/request-error'
import {
  invalidatePaymentCards,
  paymentCardsQueryOptions,
} from '../client/queries'
import type { PaymentCardDto } from '../schema'
import {
  createPaymentCard,
  setPaymentCardArchived,
  updatePaymentCard,
} from '../server/functions'
import { CardDialog, type CardSave } from './card-dialog'

function CardBalance({ card }: { card: PaymentCardDto }) {
  const amount = card.outstandingMinor
  if (amount === null)
    return <p className="text-sm text-base-content/70">Balance unavailable</p>
  return (
    <div className="sm:text-right">
      <p className="text-xs font-medium text-base-content/70">
        {amount < 0 ? 'Credit balance' : 'Outstanding debt'}
      </p>
      <Money
        value={formatMoney(Math.abs(amount), card.currency)}
        className={`block text-xl font-semibold wrap-anywhere ${amount < 0 ? 'text-success' : ''}`}
      />
    </div>
  )
}

function PaymentCardRow({
  card,
  today,
  dateFormat,
  onSave,
  onArchive,
  entryEnabled,
}: {
  card: PaymentCardDto
  today: string
  dateFormat: DateFormat
  entryEnabled: boolean
  onSave: (input: CardSave) => Promise<void>
  onArchive: (card: PaymentCardDto, archived: boolean) => Promise<void | string>
}) {
  const name = useId()
  const isArchived = card.archivedAt !== null
  const archiveLabel = isArchived ? 'Restore card' : 'Archive card'
  const secondary = [
    card.issuer,
    card.nickname,
    card.lastFour ? `Ending in ${card.lastFour}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <li className="border-t border-base-300/70 py-4">
      <article
        aria-labelledby={name}
        className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"
      >
        <div className="flex min-w-0 gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <CreditCard aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={name} className="font-semibold wrap-anywhere">
                {card.name}
              </h3>
              {isArchived && (
                <span className="badge badge-sm badge-outline">Archived</span>
              )}
            </div>
            {secondary && (
              <p className="text-sm text-base-content/70 wrap-anywhere">
                {secondary}
              </p>
            )}
            <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-base-content/70">
              <div className="flex gap-1">
                <dt>Opened</dt>
                <dd>{formatDay(card.openingDate, dateFormat)}</dd>
              </div>
              {card.creditLimitMinor !== null && (
                <div className="flex gap-1">
                  <dt>Limit</dt>
                  <dd>
                    <Money
                      value={formatMoney(card.creditLimitMinor, card.currency)}
                    />
                  </dd>
                </div>
              )}
              {card.statementDay !== null && (
                <div className="flex gap-1">
                  <dt>Statement day</dt>
                  <dd>{card.statementDay}</dd>
                </div>
              )}
              {card.dueDay !== null && (
                <div className="flex gap-1">
                  <dt>Due day</dt>
                  <dd>{card.dueDay}</dd>
                </div>
              )}
            </dl>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pl-13 sm:justify-end sm:pl-0">
          <CardBalance card={card} />
          {entryEnabled && (
            <div className="flex items-center gap-1">
              {!isArchived && (
                <CardDialog card={card} today={today} onSave={onSave} />
              )}
              <ConfirmDialog
                title={archiveLabel}
                confirmLabel={archiveLabel}
                body={
                  isArchived
                    ? `Restore “${card.name}” to your available payment methods?`
                    : `Archive “${card.name}” once its balance is zero and its recurring rules have been reassigned. Past activity will keep its card.`
                }
                onConfirm={() => onArchive(card, !isArchived)}
                trigger={
                  <TooltipButton
                    type="button"
                    aria-label={`${isArchived ? 'Restore' : 'Archive'} ${card.name}`}
                    aria-haspopup="dialog"
                    className="btn btn-square btn-ghost btn-sm"
                  >
                    {isArchived ? (
                      <Undo2 aria-hidden="true" className="size-4" />
                    ) : (
                      <Archive aria-hidden="true" className="size-4" />
                    )}
                  </TooltipButton>
                }
              />
            </div>
          )}
        </div>
      </article>
    </li>
  )
}

export function PaymentMethods({
  userId,
  dateFormat,
}: {
  userId: string
  dateFormat: DateFormat
}) {
  const id = useId()
  const client = useQueryClient()
  const [message, flash] = useFlash()
  const query = useInfiniteQuery(
    paymentCardsQueryOptions(userId, { includeArchived: true }),
  )
  const firstPage = query.data?.pages[0]
  const cards = query.data?.pages.flatMap((result) => result.items) ?? []
  const save = useMutation({
    mutationFn: (operation: CardSave) =>
      operation.kind === 'create'
        ? createPaymentCard({ data: operation.input })
        : updatePaymentCard({ data: operation.input }),
    onSuccess: async (_card, operation) => {
      await invalidatePaymentCards(client, userId)
      flash(
        operation.kind === 'create'
          ? 'Credit card added.'
          : 'Credit card updated.',
      )
    },
  })
  const archive = useMutation({
    mutationFn: (data: {
      id: string
      expectedRevision: number
      archived: boolean
    }) => setPaymentCardArchived({ data }),
    onSuccess: async (_card, change) => {
      await invalidatePaymentCards(client, userId)
      flash(change.archived ? 'Credit card archived.' : 'Credit card restored.')
    },
  })
  const saveCard = async (operation: CardSave) => {
    await save.mutateAsync(operation)
  }
  const archiveCard = async (card: PaymentCardDto, archived: boolean) => {
    try {
      await archive.mutateAsync({
        id: card.id,
        expectedRevision: card.revision,
        archived,
      })
    } catch (error) {
      return (
        await readTransactionError(
          error,
          'Could not change the card’s archive status. Try again.',
        )
      ).message
    }
  }

  return (
    <section
      aria-labelledby={id}
      className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={id} className="text-lg font-semibold">
            Payment methods
          </h2>
          {firstPage && (
            <p className="text-sm text-base-content/70">
              Card balances include unbilled activity through{' '}
              {formatDay(firstPage.asOf, dateFormat)}.
            </p>
          )}
        </div>
        {firstPage?.entryEnabled && (
          <CardDialog today={firstPage.asOf} onSave={saveCard} />
        )}
      </header>
      <p
        role="status"
        aria-live="polite"
        className={message ? 'mt-3 text-sm text-success' : 'sr-only'}
      >
        {message}
      </p>
      <ul className="mt-4">
        <li className="flex items-center gap-3 py-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-base-200 text-primary">
            <Landmark aria-hidden="true" className="size-5" />
          </span>
          <div>
            <h3 className="font-semibold">Cash &amp; Bank</h3>
            <p className="text-sm text-base-content/70">
              Default for new expenses
            </p>
          </div>
        </li>
        {firstPage &&
          cards.map((card) => (
            <PaymentCardRow
              key={card.id}
              card={card}
              today={firstPage.asOf}
              dateFormat={dateFormat}
              onSave={saveCard}
              entryEnabled={firstPage.entryEnabled}
              onArchive={archiveCard}
            />
          ))}
      </ul>
      {query.isPending && (
        <p role="status" className="mt-2 text-sm text-base-content/70">
          Loading credit cards…
        </p>
      )}
      {firstPage && cards.length === 0 && (
        <p className="mt-2 border-t border-base-300/70 pt-3 text-sm text-base-content/70">
          No credit cards added yet.
        </p>
      )}
      {query.isError && (
        <div role="alert" className="alert alert-error mt-3 text-sm">
          <span>{query.error.message}</span>
          {!query.isFetchNextPageError && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => {
                void query.refetch()
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}
      {query.hasNextPage && (
        <button
          type="button"
          className="btn btn-outline btn-sm mt-3"
          disabled={query.isFetchingNextPage}
          onClick={() => {
            void query.fetchNextPage()
          }}
        >
          {query.isFetchingNextPage ? 'Loading cards…' : 'Load more cards'}
        </button>
      )}
    </section>
  )
}
