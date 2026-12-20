import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('../../src/db/client', async () => {
  const { pool, testDb } = await import('../helpers/db')
  return { pool, db: testDb }
})

import { eq } from 'drizzle-orm'
import { ownedFilter, ownedValues } from '../../src/db/owned'
import {
  categories,
  entityRevisions,
  paymentCards,
  recurringRules,
  transactions,
  users,
} from '../../src/db/schema'
import {
  createPaymentCard,
  updatePaymentCard,
  setPaymentCardArchived,
  getPaymentCard,
  listPaymentCards,
  requireActiveCard,
} from '../../src/features/payment-cards/server/service'
import {
  createRule,
  updateRule,
} from '../../src/features/recurring/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import { testDb, truncateAll } from '../helpers/db'

const owner = { userId: crypto.randomUUID() }
const other = { userId: crypto.randomUUID() }
const categoryId = crypto.randomUUID()
// Already 2 December in the owner's time zone.
const now = new Date('2026-12-01T19:00:00.000Z')
const input = {
  name: 'Everyday',
  openingDate: '2026-12-01',
  openingAmount: '0',
}

beforeEach(async () => {
  await truncateAll()
  await testDb.insert(users).values(
    [owner, other].map(({ userId }) => ({
      id: userId,
      email: `${userId}@example.test`,
      name: 'Owner',
    })),
  )
  await testDb.insert(categories).values(
    ownedValues(owner, {
      id: categoryId,
      kind: 'expense' as const,
      name: 'Groceries',
      color: '#334455',
      icon: 'tag',
    }),
  )
})

function archive(id: string, expectedRevision = 1, archived = true) {
  return setPaymentCardArchived(owner, { id, expectedRevision, archived }, now)
}

test('user-local cutoff includes opening-day activity, refunds and repayments once per card', async () => {
  const card = await createPaymentCard(
    owner,
    { ...input, openingAmount: '12,000' },
    now,
  )
  const second = await createPaymentCard(
    owner,
    { ...input, openingAmount: '-25.50' },
    now,
  )
  const purchase = {
    userId: owner.userId,
    kind: 'expense' as const,
    cardId: card.id,
    paymentMethod: 'card' as const,
    categoryId,
    currency: 'INR',
    date: input.openingDate,
    amountMinor: 300_000,
  }
  const payment = {
    ...purchase,
    kind: 'transfer' as const,
    paymentMethod: 'cash_bank' as const,
    categoryId: null,
    amountMinor: 1_000_000,
  }
  await testDb
    .insert(transactions)
    .values(
      [
        { ...purchase, date: '2026-11-30' },
        { ...payment, date: '2026-11-30' },
        purchase,
        payment,
        { ...purchase, date: '2026-12-02', isRefund: true, amountMinor: 5_000 },
        { ...purchase, deletedAt: now },
        { ...payment, date: '2026-12-03' },
      ].map((row) => ({ ...row, id: crypto.randomUUID() })),
    )

  const page = await listPaymentCards(owner, {}, now)
  expect(page.asOf).toBe('2026-12-02')
  expect(page.items.find((row) => row.id === card.id)?.outstandingMinor).toBe(
    495_000,
  )
  expect(page.items.find((row) => row.id === second.id)?.outstandingMinor).toBe(
    -2550,
  )
  for (const [asOf, balance] of [
    ['2026-11-30', null],
    ['2026-12-01', 500_000],
    ['2026-12-03', -505_000],
  ] as const) {
    expect(
      (await getPaymentCard(owner, { id: card.id, asOf }, now))
        .outstandingMinor,
    ).toBe(balance)
  }
  await expect(archive(card.id)).rejects.toMatchObject({ code: 'CONFLICT' })
  await expect(archive(second.id)).rejects.toMatchObject({ code: 'CONFLICT' })
  const updated = await updatePaymentCard(
    owner,
    {
      id: card.id,
      expectedRevision: 1,
      openingDate: '2026-12-02',
      openingAmount: '50',
    },
    now,
  )
  expect(updated.outstandingMinor).toBe(0)
})

test('updates preserve omitted data, clear nullable details and reject competing stale revisions', async () => {
  const card = await createPaymentCard(
    owner,
    {
      ...input,
      issuer: 'Example Bank',
      lastFour: '0007',
      creditLimit: '5,000',
      statementDay: 31,
    },
    now,
  )
  const edit = {
    id: card.id,
    expectedRevision: 1,
    creditLimit: null,
    statementDay: 30,
  }
  const edits = await Promise.allSettled([
    updatePaymentCard(owner, edit, now),
    updatePaymentCard(owner, edit, now),
  ])
  expect(edits.filter((result) => result.status === 'rejected')).toMatchObject([
    { reason: { code: 'CONFLICT' } },
  ])
  const next = await updatePaymentCard(
    owner,
    { ...edit, expectedRevision: 2 },
    now,
  )
  expect(next).toMatchObject({
    revision: 2,
    issuer: 'Example Bank',
    lastFour: '0007',
    creditLimitMinor: null,
    statementDay: 30,
  })
  const history = await testDb
    .select()
    .from(entityRevisions)
    .where(
      ownedFilter(
        entityRevisions,
        owner,
        eq(entityRevisions.entityId, card.id),
      ),
    )
  expect(history).toHaveLength(2)
  expect(history.find((row) => row.action === 'update')?.diff).toMatchObject({
    creditLimitMinor: { before: 500_000, after: null },
    statementDay: { before: 31, after: 30 },
  })
})

test('archive requires active rules to be reassigned and keeps the card available for history', async () => {
  const { id } = await createPaymentCard(owner, input, now)
  await testDb.insert(recurringRules).values({
    id: crypto.randomUUID(),
    userId: owner.userId,
    kind: 'expense',
    categoryId,
    cardId: id,
    paymentMethod: 'card',
    title: 'Delivery',
    currency: 'INR',
    amountMinor: 100,
    frequency: 'monthly',
    status: 'active',
    startDate: input.openingDate,
    generateFromDate: input.openingDate,
  })
  await expect(archive(id)).rejects.toMatchObject({ code: 'CONFLICT' })
  await testDb
    .update(recurringRules)
    .set({ cardId: null, paymentMethod: 'cash_bank' })
    .where(ownedFilter(recurringRules, owner))
  await archive(id)
  expect((await listPaymentCards(owner, {}, now)).items).toEqual([])
  expect(
    (await listPaymentCards(owner, { includeArchived: true }, now)).items,
  ).toMatchObject([{ id, revision: 2, archivedAt: now.toISOString() }])
  await expect(
    testDb.transaction((tx) => requireActiveCard(owner, id, 'INR', tx)),
  ).rejects.toMatchObject({ code: 'CONFLICT' })
  await archive(id, 2, false)
  await testDb.transaction((tx) => requireActiveCard(owner, id, 'INR', tx))
  expect((await getPaymentCard(owner, { id }, now)).revision).toBe(3)
})

test('no cross-user reads, writes, archival or card references', async () => {
  const { id } = await createPaymentCard(owner, input, now)
  expect(
    (await listPaymentCards(other, { includeArchived: true }, now)).items,
  ).toEqual([])
  for (const run of [
    () => getPaymentCard(other, { id }, now),
    () =>
      updatePaymentCard(other, { id, name: 'Other', expectedRevision: 1 }, now),
    () =>
      setPaymentCardArchived(
        other,
        { id, archived: true, expectedRevision: 1 },
        now,
      ),
    () => testDb.transaction((tx) => requireActiveCard(other, id, 'INR', tx)),
  ])
    await expect(run()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(
    testDb.transaction((tx) => requireActiveCard(owner, id, 'USD', tx)),
  ).rejects.toMatchObject({ code: 'VALIDATION' })
  expect(await getPaymentCard(owner, { id }, now)).toMatchObject({
    revision: 1,
    archivedAt: null,
    name: input.name,
  })
})

test('rejects unsafe details and missing explicit opening balance before saving', async () => {
  await expect(
    createPaymentCard(owner, { ...input, cvv: 'invalid' }, now),
  ).rejects.toMatchObject({ code: 'VALIDATION' })
  await expect(
    createPaymentCard(owner, { ...input, openingAmount: undefined }, now),
  ).rejects.toMatchObject({ code: 'VALIDATION' })
  expect((await listPaymentCards(owner, {}, now)).items).toEqual([])
})

test('card lists page by stable ID without losing duplicate names', async () => {
  await testDb.insert(paymentCards).values(
    Array.from({ length: 51 }, () =>
      ownedValues(owner, {
        id: crypto.randomUUID(),
        name: input.name,
        openingDate: input.openingDate,
        openingAmountMinor: 0,
        currency: 'INR',
      }),
    ),
  )
  const first = await listPaymentCards(owner, {}, now)
  expect(first.items).toHaveLength(50)
  const second = await listPaymentCards(
    owner,
    { cursor: first.nextCursor },
    now,
  )
  expect(second.nextCursor).toBeNull()
  expect(
    new Set([...first.items, ...second.items].map((item) => item.id)).size,
  ).toBe(51)
})

test('recurring purchases keep their card and post once after a retry', async () => {
  const card = await createPaymentCard(owner, input, now)
  const values = {
    kind: 'expense',
    title: 'Subscription',
    amountMinor: 5_000,
    categoryId,
    frequency: 'monthly',
    cardId: card.id,
  }
  const foreignCard = await createPaymentCard(other, input, now)
  await expect(
    createRule(owner, { ...values, cardId: foreignCard.id }, now),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' })

  const rule = await createRule(owner, values, now)
  expect(rule.cardId).toBe(card.id)
  await expect(archive(card.id)).rejects.toMatchObject({ code: 'CONFLICT' })

  await Promise.all([
    materializeForUser(owner, now),
    materializeForUser(owner, now),
  ])
  const occurrences = await testDb
    .select()
    .from(transactions)
    .where(
      ownedFilter(
        transactions,
        owner,
        eq(transactions.recurringRuleId, rule.id),
      ),
    )
  expect(occurrences).toMatchObject([
    { cardId: card.id, paymentMethod: 'card' },
  ])
  expect(await getPaymentCard(owner, { id: card.id }, now)).toMatchObject({
    outstandingMinor: 5_000,
  })
  await updateRule(owner, { id: rule.id, cardId: null }, now)
  const nextMonth = new Date('2027-01-02T10:00:00.000Z')
  await materializeForUser(owner, nextMonth)
  const saved = await testDb
    .select()
    .from(transactions)
    .where(
      ownedFilter(
        transactions,
        owner,
        eq(transactions.recurringRuleId, rule.id),
      ),
    )
    .orderBy(transactions.date)
  expect(saved).toMatchObject([
    { cardId: card.id, paymentMethod: 'card' },
    { cardId: null, paymentMethod: 'cash_bank' },
  ])
})

test('archive refuses a zero balance with future-dated activity', async () => {
  const card = await createPaymentCard(owner, input, now)
  await testDb.insert(transactions).values(
    ownedValues(owner, {
      id: crypto.randomUUID(),
      kind: 'expense',
      currency: 'INR',
      categoryId,
      amountMinor: 5_000,
      date: '2026-12-03',
      paymentMethod: 'card',
      cardId: card.id,
    }),
  )
  await expect(archive(card.id)).rejects.toMatchObject({
    code: 'CONFLICT',
    message: 'Resolve future-dated card activity before archiving.',
  })
})
