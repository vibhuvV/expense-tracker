import { eq, or, isNull, desc, inArray, sql } from 'drizzle-orm'
import { db } from '../../../db/client'
import { ownedFilter, ownedValues, type Scope } from '../../../db/owned'
import {
  users,
  categories as c,
  transactions as t,
  recurringRules as r,
  budgets as b,
  entityRevisions,
} from '../../../db/schema'

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export function withSnapshot<T>(run: (tx: Tx) => Promise<T>) {
  return db.transaction(run, { isolationLevel: 'repeatable read' })
}

export async function snapshot(tx: Tx, scope: Scope) {
  const [account] = await tx
    .select({
      enabled: users.investmentReporting,
      reviewed: users.investmentReviewed,
    })
    .from(users)
    .where(eq(users.id, scope.userId))
  if (!account) return null
  const rows = await tx
    .select({
      id: t.id,
      category: c.name,
      categoryId: c.id,
      date: t.date,
      amountMinor: t.amountMinor,
      currency: t.currency,
      refund: t.isRefund,
      payment: t.paymentMethod,
      notes: t.notes,
      trashed: sql<boolean>`${t.deletedAt} is not null`,
      saved: t.isInvestment,
      flagged: c.isInvestment,
    })
    .from(t)
    .innerJoin(c, ownedFilter(c, scope, eq(c.id, t.categoryId)))
    .where(
      ownedFilter(
        t,
        scope,
        eq(t.kind, 'expense'),
        or(eq(t.isInvestment, true), eq(c.isInvestment, true)),
      ),
    )
    .orderBy(desc(t.date), t.id)
  const rules = await tx
    .select({
      id: r.id,
      title: r.title,
      category: c.name,
      status: r.status,
      currency: r.currency,
      amountMinor: r.amountMinor,
    })
    .from(r)
    .innerJoin(c, ownedFilter(c, scope, eq(c.id, r.categoryId)))
    .where(ownedFilter(r, scope, isNull(r.deletedAt), eq(c.isInvestment, true)))
    .orderBy(r.id)
  const budgets = await tx
    .select({
      id: b.id,
      category: c.name,
      from: b.effectiveFrom,
      currency: b.currency,
      amountMinor: b.amountMinor,
    })
    .from(b)
    .innerJoin(c, ownedFilter(c, scope, eq(c.id, b.categoryId)))
    .where(
      ownedFilter(
        b,
        scope,
        isNull(b.archivedAt),
        or(
          eq(c.isInvestment, true),
          inArray(c.id, [...new Set(rows.map((row) => row.categoryId))]),
        ),
      ),
    )
    .orderBy(b.id)
  return { ...account, rows, rules, budgets }
}

export async function classify(
  tx: Tx,
  scope: Scope,
  ids: string[],
  value: boolean,
  now: Date,
) {
  if (!ids.length) return
  await tx
    .update(t)
    .set({
      isInvestment: value,
      updatedAt: sql`greatest(${t.updatedAt} + interval '1 millisecond', ${now.toISOString()}::timestamptz)`,
    })
    .where(ownedFilter(t, scope, inArray(t.id, ids), eq(t.kind, 'expense')))
  await tx.insert(entityRevisions).values(
    ids.map((entityId) =>
      ownedValues(scope, {
        id: crypto.randomUUID(),
        entityId,
        entityType: 'transaction',
        action: 'update' as const,
        createdAt: now,
        diff: { isInvestment: { before: !value, after: value } },
      }),
    ),
  )
}

export async function archive(tx: Tx, scope: Scope, ids: string[], now: Date) {
  if (!ids.length) return
  await tx
    .update(b)
    .set({ archivedAt: now, updatedAt: now })
    .where(ownedFilter(b, scope, inArray(b.id, ids)))
  await tx.insert(entityRevisions).values(
    ids.map((entityId) =>
      ownedValues(scope, {
        id: crypto.randomUUID(),
        entityId,
        entityType: 'budget',
        action: 'delete' as const,
        createdAt: now,
        diff: { archivedAt: { before: null, after: now.toISOString() } },
      }),
    ),
  )
}

export async function setReporting(tx: Tx, scope: Scope, enabled: boolean) {
  await tx
    .update(users)
    .set({
      investmentReporting: enabled,
      ...(enabled ? { investmentReviewed: true } : {}),
    })
    .where(eq(users.id, scope.userId))
}
