import { eq } from 'drizzle-orm'
import { beforeAll, expect, test } from 'vitest'

import { ownedFilter, ownedValues } from '../../src/db/owned'
import { paymentCards, users } from '../../src/db/schema'
import { MAX_AMOUNT_MINOR } from '../../src/lib/money'
import { testDb, truncateAll } from '../helpers/db'

const owner = { userId: 'card-owner' }
const other = { userId: 'other-owner' }
const card = {
  name: 'Everyday',
  currency: 'INR',
  openingDate: '2026-12-01',
  openingAmountMinor: 0,
}

beforeAll(async () => {
  await truncateAll()
  await testDb.insert(users).values(
    [owner, other].map(({ userId }) => ({
      id: userId,
      name: userId,
      email: `${userId}@example.test`,
    })),
  )
})

test('explicit zero opens an active card with optional details unknown', async () => {
  const [row] = await testDb
    .insert(paymentCards)
    .values(ownedValues(owner, { id: 'zero', ...card }))
    .returning()
  expect(row).toMatchObject({
    ...card,
    revision: 1,
    archivedAt: null,
    issuer: null,
    nickname: null,
    lastFour: null,
    creditLimitMinor: null,
    statementDay: null,
    dueDay: null,
  })
})

test('ambiguous matches are allowed and both signed opening bounds round trip', async () => {
  const details = {
    ...card,
    issuer: 'Example Bank',
    nickname: 'Travel 0023',
    lastFour: '0023',
    creditLimitMinor: MAX_AMOUNT_MINOR,
    statementDay: 31,
    dueDay: 1,
  }
  const values = [-MAX_AMOUNT_MINOR, MAX_AMOUNT_MINOR].map(
    (openingAmountMinor, i) =>
      ownedValues(owner, { ...details, id: `match-${i}`, openingAmountMinor }),
  )
  const rows = await testDb.insert(paymentCards).values(values).returning()
  expect(rows).toMatchObject(values)
})

test('another owner cannot read or archive a card through the ownership helpers', async () => {
  const id = 'private'
  await testDb.insert(paymentCards).values(ownedValues(owner, { ...card, id }))
  const filter = ownedFilter(paymentCards, other, eq(paymentCards.id, id))
  expect(await testDb.select().from(paymentCards).where(filter)).toEqual([])
  const changed = await testDb
    .update(paymentCards)
    .set({ archivedAt: new Date() })
    .where(filter)
    .returning()
  expect(changed).toEqual([])
})

test.each([
  { name: '' },
  { name: 'Card １２３４５６７８' },
  { nickname: 'Card १२३४५६७८' },
  { issuer: 'Bank １' },
  { name: 'PIN: 1234' },
  { nickname: 'card cvv 123' },
  { issuer: 'Password=secret' },
  { name: ' Everyday' },
  { name: 'Card 12-345' },
  { name: 'A'.repeat(61) },
  { issuer: 'Bank 1' },
  { issuer: 'Bank ' },
  { issuer: 'A'.repeat(61) },
  { nickname: '12 34 5' },
  { nickname: 'A'.repeat(61) },
  { nickname: 'A\nB' },
  { lastFour: '123' },
  { lastFour: '12345' },
  { lastFour: '00a1' },
  { currency: 'USD' },
  { openingDate: 'infinity' },
  { openingAmountMinor: -MAX_AMOUNT_MINOR - 1 },
  { openingAmountMinor: MAX_AMOUNT_MINOR + 1 },
  { creditLimitMinor: 0 },
  { creditLimitMinor: MAX_AMOUNT_MINOR + 1 },
  { statementDay: 0 },
  { statementDay: 32 },
  { dueDay: 0 },
  { dueDay: 32 },
  { revision: 0 },
])('database rejects invalid metadata case %#', async (invalid) => {
  await expect(
    testDb
      .insert(paymentCards)
      .values(ownedValues(owner, { id: 'invalid', ...card, ...invalid })),
  ).rejects.toMatchObject({ cause: { code: '23514' } })
})
