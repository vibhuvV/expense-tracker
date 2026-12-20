import type { Scope } from '../../../db/owned'
import type { RevisionFieldDiff } from '../../../db/schema'
import { todayIn } from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR } from '../../../lib/money'
import {
  inWriteTransaction,
  writeRevision,
  type TransactionWrite,
} from '../../transactions/server/repo'
import {
  createPaymentCardInput,
  getPaymentCardInput,
  listPaymentCardsInput,
  paymentCardDto,
  setPaymentCardArchivedInput,
  updatePaymentCardInput,
  type PaymentCardDto,
  type PaymentCardPage,
} from '../schema'
import * as repo from './repo'
import { parseCardInput } from './validation'

const PAGE_SIZE = 50

async function todayFor(scope: Scope, now: Date) {
  const zone = await repo.userZone(scope)
  if (!zone) throw new AppError('NOT_FOUND', 'User not found.')
  return todayIn(zone, now)
}

function toDto({
  card,
  outstandingMinor,
}: {
  card: repo.CardRow
  outstandingMinor: number | null
}): PaymentCardDto {
  if (outstandingMinor !== null && !Number.isSafeInteger(outstandingMinor)) {
    throw new AppError('VALIDATION', 'The card balance is too large.')
  }
  const {
    userId: _owner,
    createdAt: _created,
    updatedAt: _updated,
    archivedAt,
    ...details
  } = card
  return paymentCardDto.parse({
    ...details,
    archivedAt: archivedAt?.toISOString() ?? null,
    outstandingMinor,
  })
}

async function readCard(
  scope: Scope,
  id: string,
  asOf: string,
  tx?: TransactionWrite,
) {
  const [row] = await repo.balances(
    scope,
    asOf,
    { id, includeArchived: true, limit: 1 },
    tx,
  )
  if (!row) throw new AppError('NOT_FOUND', 'Card not found.')
  return toDto(row)
}

export async function getPaymentCard(scope: Scope, input: unknown, now: Date) {
  const { id, asOf } = parseCardInput(getPaymentCardInput, input)
  return readCard(scope, id, asOf ?? (await todayFor(scope, now)))
}

export async function listPaymentCards(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<PaymentCardPage> {
  const options = parseCardInput(listPaymentCardsInput, input)
  const asOf = options.asOf ?? (await todayFor(scope, now))
  const rows = await repo.balances(scope, asOf, {
    ...options,
    limit: PAGE_SIZE + 1,
  })
  const items = rows.slice(0, PAGE_SIZE).map(toDto)
  return {
    asOf,
    items,
    nextCursor: rows.length > PAGE_SIZE ? (items.at(-1)?.id ?? null) : null,
  }
}

export async function requireActiveCard(
  scope: Scope,
  cardId: string,
  currency: string,
  tx: TransactionWrite,
): Promise<void> {
  const card = await repo.lockCard(scope, cardId, tx, 'share')
  if (!card) throw new AppError('NOT_FOUND', 'Card not found.')
  if (card.archivedAt)
    throw new AppError('CONFLICT', 'Reactivate this card before using it.')
  if (card.currency !== currency)
    throw new AppError('VALIDATION', 'Choose a card with the same currency.')
}

function validateAmounts(opening?: number, limit?: number | null) {
  if (
    opening !== undefined &&
    (!Number.isSafeInteger(opening) || Math.abs(opening) > MAX_AMOUNT_MINOR)
  )
    throw new AppError('VALIDATION', 'Enter a valid opening balance.')
  if (
    limit != null &&
    (!Number.isSafeInteger(limit) || limit <= 0 || limit > MAX_AMOUNT_MINOR)
  )
    throw new AppError('VALIDATION', 'Enter a positive credit limit.')
}

async function recordChange(
  scope: Scope,
  before: repo.CardRow | null,
  after: repo.CardRow,
  tx: TransactionWrite,
) {
  const diff: Record<string, RevisionFieldDiff> = {}
  for (const field of [
    'name',
    'issuer',
    'nickname',
    'lastFour',
    'openingDate',
    'openingAmountMinor',
    'currency',
    'creditLimitMinor',
    'statementDay',
    'dueDay',
    'revision',
    'archivedAt',
  ] as const) {
    const previous = before?.[field] ?? null
    const next = after[field]
    if (previous !== next) diff[field] = { before: previous, after: next }
  }
  const action = !before
    ? 'create'
    : after.archivedAt
      ? 'delete'
      : before.archivedAt
        ? 'restore'
        : 'update'
  await writeRevision(
    scope,
    {
      entityType: 'payment_card',
      entityId: after.id,
      action,
      diff,
      createdAt: after.updatedAt,
    },
    tx,
  )
}

export async function createPaymentCard(
  scope: Scope,
  input: unknown,
  now: Date,
) {
  const { openingAmount, creditLimit, ...details } = parseCardInput(
    createPaymentCardInput,
    input,
  )
  validateAmounts(openingAmount, creditLimit)
  const today = await todayFor(scope, now)
  return inWriteTransaction(scope, async (tx) => {
    const card = await repo.insertCard(
      scope,
      {
        id: crypto.randomUUID(),
        ...details,
        openingAmountMinor: openingAmount,
        creditLimitMinor: creditLimit,
        createdAt: now,
        updatedAt: now,
      },
      tx,
    )
    await recordChange(scope, null, card, tx)
    return toDto({
      card,
      outstandingMinor:
        today < card.openingDate ? null : card.openingAmountMinor,
    })
  })
}

async function changeCard(
  scope: Scope,
  id: string,
  expectedRevision: number,
  now: Date,
  changes: Partial<repo.NewCard>,
) {
  const today = await todayFor(scope, now)
  return inWriteTransaction(scope, async (tx) => {
    const card = await repo.lockCard(scope, id, tx, 'update')
    if (!card) throw new AppError('NOT_FOUND', 'Card not found.')
    if (card.revision !== expectedRevision)
      throw new AppError(
        'CONFLICT',
        'This card changed. Refresh and try again.',
      )
    if (card.archivedAt && changes.archivedAt === undefined)
      throw new AppError('CONFLICT', 'Reactivate this card before editing it.')
    if (changes.archivedAt && !card.archivedAt) {
      const current = await readCard(scope, id, today, tx)
      if (current.outstandingMinor !== 0)
        throw new AppError(
          'CONFLICT',
          'Resolve any outstanding debt or credit before archiving.',
        )
      if (await repo.hasFutureMovement(scope, card, today, tx))
        throw new AppError(
          'CONFLICT',
          'Resolve future-dated card activity before archiving.',
        )
      if (await repo.hasActiveRule(scope, id, tx))
        throw new AppError(
          'CONFLICT',
          'Reassign active recurring purchases before archiving.',
        )
    }
    const changed = (Object.keys(changes) as Array<keyof typeof changes>).some(
      (key) => changes[key] !== undefined && changes[key] !== card[key],
    )
    if (changed && !(changes.archivedAt && card.archivedAt)) {
      const saved = await repo.updateCard(
        scope,
        id,
        { ...changes, revision: card.revision + 1, updatedAt: now },
        tx,
      )
      await recordChange(scope, card, saved, tx)
    }
    return readCard(scope, id, today, tx)
  })
}

export async function updatePaymentCard(
  scope: Scope,
  input: unknown,
  now: Date,
) {
  const { id, expectedRevision, openingAmount, creditLimit, ...details } =
    parseCardInput(updatePaymentCardInput, input)
  validateAmounts(openingAmount, creditLimit)
  return changeCard(scope, id, expectedRevision, now, {
    ...details,
    openingAmountMinor: openingAmount,
    creditLimitMinor: creditLimit,
  })
}

export async function setPaymentCardArchived(
  scope: Scope,
  input: unknown,
  now: Date,
) {
  const { id, expectedRevision, archived } = parseCardInput(
    setPaymentCardArchivedInput,
    input,
  )
  return changeCard(scope, id, expectedRevision, now, {
    archivedAt: archived ? now : null,
  })
}
