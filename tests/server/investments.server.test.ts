import { beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'

vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})
import { db } from '../../src/db/client'
import {
  users,
  categories,
  transactions,
  entityRevisions,
  budgets,
} from '../../src/db/schema'
import {
  applyReview,
  reviewInvestments,
} from '../../src/features/investments/server/service'
import { setupTestDb, truncateAll } from '../helpers/db'

const now = new Date('2026-10-15T12:00:00Z')
const scope = { userId: 'alice' }
const other = { userId: 'bob' }
beforeAll(async () => {
  await setupTestDb()
})
beforeEach(async () => {
  await truncateAll()
  for (const { userId } of [scope, other]) {
    await db
      .insert(users)
      .values({ id: userId, email: userId + '@example.com', name: userId })
    await db.insert(categories).values({
      id: userId,
      userId,
      name: 'Retirement',
      kind: 'expense',
      icon: 'tag',
      color: '#123456',
      isInvestment: true,
    })
    await db.insert(transactions).values(
      ['a', 'b'].map((id) => ({
        id: userId + id,
        userId,
        kind: 'expense' as const,
        categoryId: userId,
        date: '2026-10-01',
        amountMinor: 5000,
        currency: 'INR',
        updatedAt: now,
      })),
    )
    await db.insert(budgets).values({
      id: userId,
      userId,
      categoryId: userId,
      amountMinor: 5000,
      currency: 'INR',
      effectiveFrom: '2026-10-01',
    })
  }
})
test('opt-in confirms only reviewed records and preserves exclusions and revisions on rollback', async () => {
  const before = await reviewInvestments(scope)
  expect(before.enabled).toBe(false)
  expect(before.rows.map((row) => row.id)).toEqual(['alicea', 'aliceb'])
  expect(before.rows.every((row) => row.selected)).toBe(true)
  const decision = {
    enabled: true,
    token: before.token,
    excludedIds: ['aliceb'],
    archiveBudgetIds: ['alice'],
  }
  await expect(applyReview(other, decision, now)).rejects.toMatchObject({
    code: 'CONFLICT',
  })
  await expect(
    applyReview(scope, { ...decision, archiveBudgetIds: ['bob'] }, now),
  ).rejects.toMatchObject({ code: 'VALIDATION' })
  await applyReview(scope, decision, now)
  const after = await reviewInvestments(scope)
  expect(after.enabled).toBe(true)
  expect(after.rows.map((row) => row.selected)).toEqual([true, false])
  expect(after.budgets).toHaveLength(0)
  expect((await reviewInvestments(other)).budgets).toHaveLength(1)
  await applyReview(scope, { enabled: false }, now)
  const off = await reviewInvestments(scope)
  expect(off.enabled).toBe(false)
  expect(off.rows.map((row) => row.selected)).toEqual([true, false])
  await applyReview(
    scope,
    { ...decision, token: off.token, archiveBudgetIds: [] },
    now,
  )
  expect(await db.select().from(entityRevisions)).toHaveLength(2)
  const [changed] = await db
    .select()
    .from(transactions)
    .where(eq(transactions.id, 'alicea'))
  expect(changed?.updatedAt.getTime()).toBeGreaterThan(now.getTime())
})
test('a category change invalidates a pending preview without enabling reporting', async () => {
  const { token } = await reviewInvestments(scope)
  await db
    .update(categories)
    .set({ isInvestment: false })
    .where(eq(categories.id, scope.userId))
  await expect(
    applyReview(
      scope,
      { enabled: true, token, excludedIds: [], archiveBudgetIds: [] },
      now,
    ),
  ).rejects.toMatchObject({ code: 'CONFLICT' })
  expect((await reviewInvestments(scope)).enabled).toBe(false)
})

test('budgets remain visible for saved contributions after a flag changes', async () => {
  await db
    .update(transactions)
    .set({ isInvestment: true })
    .where(eq(transactions.id, 'alicea'))
  await db
    .update(categories)
    .set({ isInvestment: false })
    .where(eq(categories.id, scope.userId))
  const review = await reviewInvestments(scope)
  expect(review.rows.map((row) => row.id)).toEqual(['alicea'])
  expect(review.budgets.map((budget) => budget.id)).toEqual(['alice'])
})
