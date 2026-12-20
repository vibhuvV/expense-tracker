import type { Scope } from '../../../db/owned'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR } from '../../../lib/money'
import {
  inWriteTransaction,
  writeRevision,
  type TransactionWrite,
} from './repo'
import { TRANSACTION_ENTITY } from './service'
import { repairManifest, type RepairItem } from '../repair-schema'
import {
  lockOriginalExpenseCategory,
  lockSelection,
  paymentStorage,
  reclassify,
  repairHistory,
} from './repair-repo'

type Mode = 'preview' | 'apply' | 'undo'
type Status = 'ready' | 'applied' | 'undone'

function conflict(): never {
  throw new AppError(
    'CONFLICT',
    'The selected payment or card has changed or is ineligible. Review it again.',
  )
}

async function repairOne(
  scope: Scope,
  item: RepairItem,
  mode: Mode,
  legacy: boolean,
  tx: TransactionWrite,
) {
  const { transactionId, cardId, revisionId } = item
  const { card, row } = await lockSelection(scope, item, legacy, tx)
  if (!card || !row)
    throw new AppError('NOT_FOUND', 'Transaction or card not found.')
  if (
    card.archivedAt ||
    card.revision !== item.expectedCardRevision ||
    row.deletedAt ||
    row.recurringRuleId !== null ||
    row.recurringOccurrenceId !== null ||
    row.currency !== card.currency ||
    row.isRefund !== false ||
    !Number.isSafeInteger(row.amountMinor) ||
    row.amountMinor <= 0 ||
    row.amountMinor > MAX_AMOUNT_MINOR
  )
    conflict()

  const result = (status: Status, categoryId: string | null) => ({
    transactionId,
    cardId,
    date: row.date,
    amountMinor: row.amountMinor,
    currency: row.currency,
    categoryId,
    beforeOpening: row.date < card.openingDate,
    status,
  })
  const { applied, undone } = await repairHistory(scope, item, tx)
  const unknownExpense =
    row.kind === 'expense' && row.paymentMethod === null && row.cardId === null
  const undo = mode === 'undo'
  let categoryId = row.categoryId
  if (applied) {
    const original = applied.diff.categoryId?.before
    if (
      applied.entityType !== TRANSACTION_ENTITY ||
      applied.entityId !== transactionId ||
      applied.action !== 'update' ||
      applied.diff.cardId?.after !== cardId ||
      applied.diff.kind?.after !== 'transfer' ||
      applied.diff.updatedAt?.before !== item.expectedUpdatedAt ||
      applied.diff.cardRevision?.after !== item.expectedCardRevision ||
      typeof original !== 'string'
    )
      conflict()
    categoryId = original
    if (undone) {
      if (
        mode === 'apply' ||
        !unknownExpense ||
        row.categoryId !== categoryId ||
        undone.entityId !== transactionId ||
        undone.createdAt.getTime() !== row.updatedAt.getTime()
      )
        conflict()
      return result('undone', categoryId)
    }
    if (
      row.kind !== 'transfer' ||
      row.categoryId !== null ||
      row.paymentMethod !== 'cash_bank' ||
      row.cardId !== cardId ||
      row.updatedAt.getTime() !== applied.createdAt.getTime()
    )
      conflict()
    // The CLI rechecks the original review before a retry or an undo.
    if (mode === 'preview') return result('applied', categoryId)
    if (!undo) return result('applied', null)
  } else {
    if (
      undo ||
      undone ||
      !unknownExpense ||
      !categoryId ||
      row.updatedAt.toISOString() !== item.expectedUpdatedAt
    )
      conflict()
    if (mode === 'preview') return result('ready', categoryId)
  }

  // Keep even an immediate undo distinguishable at JS millisecond precision.
  const now = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1))
  const restored = undo ? categoryId : null
  if (restored && !(await lockOriginalExpenseCategory(scope, restored, tx))) {
    throw new AppError(
      'CONFLICT',
      'The original expense category no longer exists.',
    )
  }
  if (!(await reclassify(scope, item, restored, now, tx))) conflict()
  await writeRevision(
    scope,
    {
      entityId: transactionId,
      entityType: TRANSACTION_ENTITY,
      action: 'update',
      createdAt: now,
      diff: {
        kind: { before: row.kind, after: undo ? 'expense' : 'transfer' },
        categoryId: { before: row.categoryId, after: restored },
        paymentMethod: {
          before: row.paymentMethod,
          after: undo ? null : 'cash_bank',
        },
        cardId: { before: row.cardId, after: undo ? null : cardId },
        updatedAt: {
          before: row.updatedAt.toISOString(),
          after: now.toISOString(),
        },
        ...(undo
          ? { undoOf: { before: revisionId, after: null } }
          : { cardRevision: { before: null, after: card.revision } }),
      },
    },
    tx,
    undo ? undefined : revisionId,
  )
  return result(undo ? 'undone' : 'applied', restored)
}

export async function repairPayments(
  scope: Scope,
  items: RepairItem[],
  mode: Mode,
  existingTx?: TransactionWrite,
) {
  const manifest = repairManifest.safeParse({ userId: scope.userId, items })
  if (!manifest.success || !['preview', 'apply', 'undo'].includes(mode)) {
    throw new AppError('VALIDATION', 'Review the payment selection and action.')
  }
  const selection = manifest.data.items
  async function update(tx: TransactionWrite) {
    const storage = await paymentStorage(tx)
    if (
      storage === 'incomplete' ||
      (storage === 'legacy' && mode !== 'preview')
    ) {
      throw new AppError(
        'CONFLICT',
        'Payment storage must be installed before repairing transactions.',
      )
    }
    const results = []
    for (const item of selection) {
      results.push(await repairOne(scope, item, mode, storage === 'legacy', tx))
    }
    return results
  }
  return inWriteTransaction(scope, update, existingTx)
}
