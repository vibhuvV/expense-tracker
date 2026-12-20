import { asc, eq, gt, gte, isNull, lte, sql } from 'drizzle-orm'

import { debtMinor } from '../../../db/reporting'
import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  paymentCards as cards,
  recurringRules,
  transactions as entries,
  users,
} from '../../../db/schema'

type TransactionWrite = Parameters<Parameters<typeof db.transaction>[0]>[0]
export type CardRow = typeof cards.$inferSelect
export type NewCard = Omit<typeof cards.$inferInsert, 'userId'>

export async function userZone(scope: Scope) {
  const [user] = await db
    .select({ timeZone: users.timeZone })
    .from(users)
    .where(eq(users.id, scope.userId))
  return user?.timeZone
}

// Only active movements on or after the opening date affect debt. A left
// join retains cards that have no activity, including a zero opening basis.
export function balances(
  scope: Scope,
  asOf: string,
  options: {
    id?: string
    cursor?: string
    includeArchived: boolean
    limit: number
  },
  executor: typeof db | TransactionWrite = db,
) {
  return executor
    .select({
      card: cards,
      outstandingMinor: sql<number | null>`
      case when ${cards.openingDate} <= ${asOf} then
        (${cards.openingAmountMinor} + coalesce(sum(${debtMinor}), 0))::bigint
      end`,
    })
    .from(cards)
    .leftJoin(
      entries,
      ownedFilter(
        entries,
        scope,
        eq(entries.cardId, cards.id),
        eq(entries.currency, cards.currency),
        isNull(entries.deletedAt),
        gte(entries.date, cards.openingDate),
        lte(entries.date, asOf),
      ),
    )
    .where(
      ownedFilter(
        cards,
        scope,
        options.id ? eq(cards.id, options.id) : undefined,
        options.cursor ? gt(cards.id, options.cursor) : undefined,
        options.includeArchived ? undefined : isNull(cards.archivedAt),
      ),
    )
    .groupBy(cards.id)
    .orderBy(asc(cards.id))
    .limit(options.limit)
}

// A payment or rule holds a shared lock until commit, so archival cannot
// race the call that checked the card was active.
export async function lockCard(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
  mode: 'share' | 'update',
) {
  const [row] = await tx
    .select()
    .from(cards)
    .where(ownedFilter(cards, scope, eq(cards.id, id)))
    .for(mode)
  return row
}

export async function hasFutureMovement(
  scope: Scope,
  card: CardRow,
  today: string,
  tx: TransactionWrite,
) {
  const [row] = await tx
    .select({ id: entries.id })
    .from(entries)
    .where(
      ownedFilter(
        entries,
        scope,
        eq(entries.cardId, card.id),
        isNull(entries.deletedAt),
        gt(entries.date, today),
        gte(entries.date, card.openingDate),
      ),
    )
    .limit(1)
  return row !== undefined
}

export async function hasActiveRule(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
) {
  const [rule] = await tx
    .select({ id: recurringRules.id })
    .from(recurringRules)
    .where(
      ownedFilter(
        recurringRules,
        scope,
        eq(recurringRules.cardId, id),
        eq(recurringRules.status, 'active'),
        isNull(recurringRules.deletedAt),
      ),
    )
    .limit(1)
  return !!rule
}

export async function insertCard(
  scope: Scope,
  values: NewCard,
  tx: TransactionWrite,
) {
  const [card] = await tx
    .insert(cards)
    .values(ownedValues(scope, values))
    .returning()
  if (!card) throw new Error('Card insert returned no row.')
  return card
}

export async function updateCard(
  scope: Scope,
  id: string,
  values: Partial<NewCard>,
  tx: TransactionWrite,
) {
  const [card] = await tx
    .update(cards)
    .set(values)
    .where(ownedFilter(cards, scope, eq(cards.id, id)))
    .returning()
  if (!card) throw new Error('Locked card no longer available.')
  return card
}
