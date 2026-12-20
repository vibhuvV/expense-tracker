import { eq, or, sql } from 'drizzle-orm'

import { ownedFilter, type Scope } from '../../../db/owned'
import {
  categories,
  entityRevisions,
  paymentCards,
  transactions,
} from '../../../db/schema'
import type { TransactionWrite } from './repo'
import type { RepairItem } from '../repair-schema'

// Preview also supports the legacy schema. A partially installed migration
// must never make an existing payment method look unknown.
export async function paymentStorage(tx: TransactionWrite) {
  const { rows } = await tx.execute<{ fields: number; nullable: boolean }>(sql`
    select count(*) filter (where attname in ('payment_method', 'card_id', 'is_refund'))::int as fields,
           bool_or(attname = 'category_id' and not attnotnull) as nullable
    from pg_attribute where attrelid = 'transactions'::regclass and not attisdropped
  `)
  const [row] = rows
  if (row?.fields === 0 && !row.nullable) return 'legacy'
  if (row?.fields === 3 && row.nullable) return 'ready'
  return 'incomplete'
}

export async function lockOriginalExpenseCategory(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
) {
  const [category] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(
      ownedFilter(
        categories,
        scope,
        eq(categories.id, id),
        eq(categories.kind, 'expense'),
      ),
    )
    .for('key share')
  return category !== undefined
}

export async function lockSelection(
  scope: Scope,
  item: RepairItem,
  legacy: boolean,
  tx: TransactionWrite,
) {
  const [card] = await tx
    .select({
      revision: paymentCards.revision,
      currency: paymentCards.currency,
      openingDate: paymentCards.openingDate,
      archivedAt: paymentCards.archivedAt,
    })
    .from(paymentCards)
    .where(ownedFilter(paymentCards, scope, eq(paymentCards.id, item.cardId)))
    .for('share')
  const [row] = await tx
    .select({
      kind: sql<string>`${transactions.kind}`,
      categoryId: sql<string | null>`${transactions.categoryId}`,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      date: transactions.date,
      updatedAt: transactions.updatedAt,
      deletedAt: transactions.deletedAt,
      recurringRuleId: transactions.recurringRuleId,
      recurringOccurrenceId: transactions.recurringOccurrenceId,
      paymentMethod: legacy
        ? sql<null>`null`
        : sql<string | null>`payment_method`,
      cardId: legacy ? sql<null>`null` : sql<string | null>`card_id`,
      isRefund: legacy ? sql<boolean>`false` : sql<boolean>`is_refund`,
    })
    .from(transactions)
    .where(
      ownedFilter(transactions, scope, eq(transactions.id, item.transactionId)),
    )
    .for('update')
  return { card, row }
}

export async function repairHistory(
  scope: Scope,
  item: RepairItem,
  tx: TransactionWrite,
) {
  const history = await tx
    .select()
    .from(entityRevisions)
    .where(
      ownedFilter(
        entityRevisions,
        scope,
        or(
          eq(entityRevisions.id, item.revisionId),
          sql`${entityRevisions.diff}->'undoOf'->>'before' = ${item.revisionId}`,
        ),
      ),
    )
  return {
    applied: history.find((r) => r.id === item.revisionId),
    undone: history.find((r) => r.diff.undoOf?.before === item.revisionId),
  }
}

// Change only the classification. The service holds the row lock from
// lockSelection through this update and its accompanying revision.
export async function reclassify(
  scope: Scope,
  item: RepairItem,
  restoreCategoryId: string | null,
  updatedAt: Date,
  tx: TransactionWrite,
) {
  const changes =
    restoreCategoryId === null
      ? sql`kind = 'transfer', category_id = null, payment_method = 'cash_bank', card_id = ${item.cardId}`
      : sql`kind = 'expense', category_id = ${restoreCategoryId}, payment_method = null, card_id = null`
  const result = await tx.execute(sql`
    update ${transactions} set ${changes}, updated_at = ${updatedAt.toISOString()}::timestamptz
    where ${ownedFilter(transactions, scope, eq(transactions.id, item.transactionId))}
  `)
  return result.rowCount === 1
}
