import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

vi.mock('../../src/db/client', async () => {
  const { pool, testDb } = await import('../helpers/db')
  return { pool, db: testDb }
})

import { eq, sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { PoolClient } from 'pg'
import * as schema from '../../src/db/schema'
import type { RepairItem } from '../../src/features/transactions/repair-schema'
import { repairPayments } from '../../src/features/transactions/server/repair'
import { pool, schemaName, setupTestDb, testDb } from '../helpers/db'

const {
  categories,
  entityRevisions,
  paymentCards,
  tags,
  transactions,
  transactionTags,
  users,
} = schema
const owner = { userId: crypto.randomUUID() }
const other = { userId: crypto.randomUUID() }
const cardId = crypto.randomUUID()
const otherCardId = crypto.randomUUID()
const categoryId = crypto.randomUUID()
const otherCategoryId = crypto.randomUUID()
const transactionId = crypto.randomUUID()
const secondId = crypto.randomUUID()
const otherTransactionId = crypto.randomUUID()
const tagId = crypto.randomUUID()
const updatedAt = new Date('2026-12-02T12:00:00.123Z')
const staleUpdatedAt = '2026-12-02T12:00:00.122Z'
let fixtureDbReady = false
const transaction = {
  id: transactionId,
  userId: owner.userId,
  kind: 'expense' as const,
  amountMinor: 200_050,
  currency: 'INR',
  date: '2026-11-30',
  categoryId,
  notes: 'Example bill payment',
  createdAt: updatedAt,
  updatedAt,
}

function repairItem(overrides: Partial<RepairItem> = {}): RepairItem {
  return {
    transactionId,
    cardId,
    expectedCardRevision: 1,
    expectedUpdatedAt: updatedAt.toISOString(),
    revisionId: crypto.randomUUID(),
    ...overrides,
  }
}

beforeAll(async () => {
  await setupTestDb()
  fixtureDbReady = true
  const owners = [owner, other]
  await testDb.insert(users).values(
    owners.map(({ userId }) => ({
      id: userId,
      name: 'Repair fixture',
      email: `${userId}@example.test`,
    })),
  )
  await testDb.insert(categories).values(
    owners.map(({ userId }, i) => ({
      id: i === 0 ? categoryId : otherCategoryId,
      userId,
      name: 'Bills',
      kind: 'expense' as const,
      color: '#3b82f6',
      icon: 'tag',
    })),
  )
  await testDb.insert(paymentCards).values(
    owners.map(({ userId }, i) => ({
      id: i === 0 ? cardId : otherCardId,
      userId,
      name: 'Example card',
      openingDate: '2026-12-01',
      openingAmountMinor: 0,
      currency: 'INR',
    })),
  )
  await testDb.insert(transactions).values([
    transaction,
    { ...transaction, id: secondId, date: '2026-12-01' },
    {
      ...transaction,
      id: otherTransactionId,
      userId: other.userId,
      categoryId: otherCategoryId,
    },
  ])
  // PostgreSQL's timestamp precision is higher than the JavaScript Date returned to reviewers.
  await testDb.execute(sql`
    update ${transactions} set updated_at = ${'2026-12-02T12:00:00.123456Z'}::timestamptz
    where ${transactions.id} = ${transactionId}
  `)
  await testDb
    .insert(tags)
    .values({ id: tagId, userId: owner.userId, name: 'Bills' })
  await testDb.insert(transactionTags).values({
    id: crypto.randomUUID(),
    userId: owner.userId,
    transactionId,
    tagId,
  })
})

afterAll(async () => {
  if (!fixtureDbReady) return
  await testDb.delete(users).where(eq(users.id, owner.userId))
  await testDb.delete(users).where(eq(users.id, other.userId))
})

describe('repair preview on current storage', () => {
  test('shows legacy expenses in order and flags ones before the opening day', async () => {
    const results = await repairPayments(
      owner,
      [repairItem(), repairItem({ transactionId: secondId })],
      'preview',
    )
    expect(results).toEqual([
      {
        transactionId,
        cardId,
        categoryId,
        date: transaction.date,
        amountMinor: transaction.amountMinor,
        currency: 'INR',
        beforeOpening: true,
        status: 'ready',
      },
      {
        transactionId: secondId,
        cardId,
        categoryId,
        date: '2026-12-01',
        amountMinor: transaction.amountMinor,
        currency: 'INR',
        beforeOpening: false,
        status: 'ready',
      },
    ])
    expect(
      await testDb
        .select()
        .from(transactions)
        .where(eq(transactions.id, transactionId)),
    ).toMatchObject([transaction])
    expect(
      await testDb
        .select()
        .from(entityRevisions)
        .where(eq(entityRevisions.userId, owner.userId)),
    ).toEqual([])
  })

  test('requires reviewed timestamps and card revisions', async () => {
    for (const item of [
      repairItem({ expectedUpdatedAt: staleUpdatedAt }),
      repairItem({ expectedCardRevision: 2 }),
    ]) {
      await expect(
        repairPayments(owner, [item], 'preview'),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
    }
  })

  test('rejects a foreign transaction or destination card', async () => {
    for (const item of [
      repairItem({ transactionId: otherTransactionId }),
      repairItem({ cardId: otherCardId }),
    ]) {
      await expect(
        repairPayments(owner, [item], 'preview'),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    }
  })

  test('gates writes until payment storage is installed', async () => {
    for (const mode of ['apply', 'undo'] as const) {
      await expect(
        repairPayments(owner, [repairItem()], mode),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        message:
          'Payment storage must be installed before repairing transactions.',
      })
    }
  })
})

describe('repair writes with payment storage', () => {
  let client: PoolClient | undefined
  let repairDb: NodePgDatabase<typeof schema>
  let restoreTransaction: (() => void) | undefined

  beforeAll(async () => {
    const connection = await pool.connect()
    client = connection
    repairDb = drizzle(connection, { schema })
    // Shadow the affected tables on one connection so the migration suite still sees 0012.
    await connection.query(`
      create temporary table transactions (like ${schemaName}.transactions including all);
      alter table pg_temp.transactions
        alter column kind type text using kind::text,
        alter column category_id drop not null,
        add column payment_method text,
        add column card_id text,
        add column is_refund boolean not null default false;
      create temporary table entity_revisions (like ${schemaName}.entity_revisions including all);
    `)
    const spy = vi
      .spyOn(testDb, 'transaction')
      .mockImplementation(repairDb.transaction.bind(repairDb))
    restoreTransaction = () => {
      spy.mockRestore()
    }
  })

  afterAll(() => {
    restoreTransaction?.()
    client?.release(true)
  })

  beforeEach(async () => {
    await repairDb.execute(
      sql.raw(`
      truncate pg_temp.transactions, pg_temp.entity_revisions;
      insert into pg_temp.transactions select * from ${schemaName}.transactions;
    `),
    )
  })

  async function paymentFields(id = transactionId) {
    const result = await repairDb.execute<{
      kind: string
      category_id: string | null
      payment_method: string | null
      card_id: string | null
      is_refund: boolean
    }>(sql`
      select kind, category_id, payment_method, card_id, is_refund
      from pg_temp.transactions where id = ${id}
    `)
    return result.rows[0]
  }

  const originalPayment = {
    kind: 'expense',
    category_id: categoryId,
    payment_method: null,
    card_id: null,
    is_refund: false,
  }

  test('converts in place, preserves details, and records retry-safe apply and undo revisions', async () => {
    const item = repairItem()
    const originalPreview = await repairPayments(owner, [item], 'preview')
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await repairPayments(owner, [item], 'apply')).toMatchObject([
        { status: 'applied' },
      ])
    }
    expect(await paymentFields()).toEqual({
      kind: 'transfer',
      category_id: null,
      payment_method: 'cash_bank',
      card_id: cardId,
      is_refund: false,
    })
    await expect(repairPayments(owner, [item], 'preview')).resolves.toEqual(
      originalPreview.map((row) => ({ ...row, status: 'applied' })),
    )
    const converted = await repairDb
      .select()
      .from(transactions)
      .where(eq(transactions.id, transactionId))
    expect(converted).toMatchObject([
      {
        id: transactionId,
        amountMinor: transaction.amountMinor,
        date: transaction.date,
        notes: transaction.notes,
        currency: 'INR',
        createdAt: updatedAt,
      },
    ])
    expect(
      await repairDb
        .select()
        .from(transactionTags)
        .where(eq(transactionTags.transactionId, transactionId)),
    ).toMatchObject([{ tagId }])
    const [applied] = await repairDb.select().from(entityRevisions)
    expect(applied).toMatchObject({
      entityId: transactionId,
      userId: owner.userId,
      action: 'update',
      diff: {
        kind: { before: 'expense', after: 'transfer' },
        categoryId: { before: categoryId, after: null },
        paymentMethod: { before: null, after: 'cash_bank' },
        cardId: { before: null, after: cardId },
      },
    })

    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await repairPayments(owner, [item], 'undo')).toMatchObject([
        { status: 'undone' },
      ])
    }
    expect(await paymentFields()).toEqual(originalPayment)
    await expect(repairPayments(owner, [item], 'preview')).resolves.toEqual(
      originalPreview.map((row) => ({ ...row, status: 'undone' })),
    )
    const history = await repairDb.select().from(entityRevisions)
    expect(history).toHaveLength(2)
    expect(history).toContainEqual(applied)
    expect(history).toContainEqual(
      expect.objectContaining({
        diff: expect.objectContaining({
          kind: { before: 'transfer', after: 'expense' },
          categoryId: { before: null, after: categoryId },
        }),
      }),
    )
  })

  test('rolls the whole batch back when a later expense is stale', async () => {
    await expect(
      repairPayments(
        owner,
        [
          repairItem(),
          repairItem({
            transactionId: secondId,
            expectedUpdatedAt: staleUpdatedAt,
          }),
        ],
        'apply',
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await paymentFields()).toEqual(originalPayment)
    expect(await paymentFields(secondId)).toEqual(originalPayment)
    expect(await repairDb.select().from(entityRevisions)).toEqual([])
  })

  test('apply cannot read or alter another user’s transaction or card', async () => {
    for (const item of [
      repairItem({ transactionId: otherTransactionId }),
      repairItem({ cardId: otherCardId }),
    ]) {
      await expect(
        repairPayments(owner, [item], 'apply'),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    }
    expect(await paymentFields()).toEqual(originalPayment)
    expect(await paymentFields(otherTransactionId)).toEqual({
      ...originalPayment,
      category_id: otherCategoryId,
    })
    expect(await repairDb.select().from(entityRevisions)).toEqual([])
  })

  test('refuses undo after a later transaction edit', async () => {
    const item = repairItem()
    await repairPayments(owner, [item], 'apply')
    await repairDb.execute(
      sql`update pg_temp.transactions set updated_at = updated_at + interval '1 day' where id = ${transactionId}`,
    )
    await expect(repairPayments(owner, [item], 'undo')).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    expect(await paymentFields()).toMatchObject({
      kind: 'transfer',
      card_id: cardId,
    })
    expect(await repairDb.select().from(entityRevisions)).toHaveLength(1)
  })

  test.each([
    sql`deleted_at = now()`,
    sql`recurring_rule_id = 'example-rule'`,
    sql`payment_method = 'cash_bank'`,
  ])('rejects an ineligible expense case %#', async (change) => {
    await repairDb.execute(
      sql`update pg_temp.transactions set ${change} where id = ${transactionId}`,
    )
    await expect(
      repairPayments(owner, [repairItem()], 'apply'),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await repairDb.select().from(entityRevisions)).toEqual([])
  })
})
