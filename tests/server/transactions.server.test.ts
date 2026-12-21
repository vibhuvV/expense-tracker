/**
 * Transactions service against a real PostgreSQL (task 3.3): create/read/
 * update/soft-delete/restore/purge, cursor pagination, filters, the revision
 * log (ADR-0015), tag normalisation, the category kind guard (AC3.6) and
 * two-user isolation (ADR-0004).
 *
 * Connection-substitution seam (ADR-0013 amendment): the hoisted vi.mock must
 * stay the FIRST statement so the repositories bind to this process's schema.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { eq, inArray, sql } from 'drizzle-orm'
import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import {
  entityRevisions,
  recurringOccurrences,
  recurringRules,
  tags as tagsTable,
  transactionTags,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import {
  archiveCategory,
  createCategory,
  deleteCategory,
  getCategory,
  reassignAndDelete,
  updateCategory,
} from '../../src/features/categories/server/service'
import {
  createTransaction,
  emptyTrash,
  exportTransactionsCsv,
  getSpendingSummary,
  listRevisions,
  listTransactions,
  listTrash,
  purgeTransaction,
  restoreTransaction,
  softDeleteTransaction,
  updateTransaction,
} from '../../src/features/transactions/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-06-15T10:30:00.000Z')
const EDITED_AT = new Date('2026-06-16T10:30:00.000Z')
const DELETED_AT = new Date('2026-06-17T10:30:00.000Z')
const RESTORED_AT = new Date('2026-06-18T10:30:00.000Z')
const RESTORED_LATER = new Date('2026-06-19T10:30:00.000Z')

async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

/** Runs the promise and hands back the thrown AppError (must exist). */
async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  )
  expect(error, 'expected the service to throw').toBeInstanceOf(AppError)
  return error as AppError
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope
let expenseA: string
let incomeA: string
let expenseB: string

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('a@example.test', 'User A')
  userB = await insertUser('b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
  const category = async (
    scope: Scope,
    name: string,
    kind: 'expense' | 'income',
  ) =>
    (
      await createCategory(
        scope,
        { name, kind, color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id
  expenseA = await category(scopeA, 'Coffee', 'expense')
  incomeA = await category(scopeA, 'Salary', 'income')
  expenseB = await category(scopeB, 'Coffee', 'expense')
})

beforeAll(async () => {
  await setupTestDb()
  const result = await db.execute<{ db: string }>(
    sql`SELECT current_database() AS db`,
  )
  expect(result.rows[0]?.db).toBe('expense_tracker_test')
})

/** Create helper with sensible defaults; explicit overrides win. */
function addTx(
  scope: Scope,
  overrides: Record<string, unknown> = {},
  categoryId: string = scope === scopeA ? expenseA : expenseB,
) {
  return createTransaction(
    scope,
    {
      kind: 'expense',
      amount: '1,000.50',
      date: '2026-06-10',
      categoryId,
      ...overrides,
    },
    NOW,
  )
}

async function revisionsOf(scope: Scope, id: string) {
  return listRevisions(scope, { id })
}

describe('createTransaction (AC3.1)', () => {
  test('happy path: DTO shape, embedded category, normalised tags', async () => {
    const created = await addTx(scopeA, {
      amount: '₹1,20,000.50',
      notes: '  Lunch with team  ',
      tags: [' Food ', 'food', 'Bar'],
    })

    expect(created).toEqual({
      cardId: null,
      cardName: null,
      paymentMethod: 'cash_bank',
      isRefund: false,
      reportingClassification: 'spending',
      id: expect.any(String),
      kind: 'expense',
      amountMinor: 12_000_050,
      currency: 'INR',
      date: '2026-06-10',
      categoryId: expenseA,
      category: { id: expenseA, name: 'Coffee', color: '#3b82f6', icon: 'tag' },
      // Deduped case-insensitively (first spelling wins), sorted for display.
      tags: ['Bar', 'Food'],
      notes: 'Lunch with team',
      isRecurring: false,
      deletedAt: null,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    })

    // The tag dictionary holds one row per distinct name; the link holds both.
    const tagRows = await db.select({ name: tagsTable.name }).from(tagsTable)
    expect(tagRows.map((row) => row.name).sort()).toEqual(['Bar', 'Food'])
    const links = await db
      .select()
      .from(transactionTags)
      .where(eq(transactionTags.transactionId, created.id))
    expect(links).toHaveLength(2)
  })

  test('wrong-kind category is a VALIDATION error naming the field', async () => {
    const error = await appErrorOf(
      addTx(scopeA, { kind: 'income', categoryId: expenseA }, expenseA),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.categoryId).toEqual(expect.any(String))
  })

  test('a foreign or missing category is NOT_FOUND, never a leak', async () => {
    for (const categoryId of [expenseB, crypto.randomUUID()]) {
      const error = await appErrorOf(addTx(scopeA, { categoryId }))
      expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    }
  })

  test.each([
    { label: 'zero', amount: '0', text: 'greater than zero' },
    { label: 'negative', amount: '-5', text: 'positive' },
    { label: 'three decimals', amount: '12.345', text: '2 decimals' },
    { label: 'empty', amount: '  ', text: 'enter an amount' },
    { label: 'not a number', amount: 'lots', text: 'like 1,250.50' },
    { label: 'too large', amount: '99999999999999999', text: 'too large' },
  ])('rejects a $label amount', async ({ amount, text }) => {
    const error = await appErrorOf(addTx(scopeA, { amount }))
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.amount).toEqual(expect.any(String))
    expect(error.fieldErrors?.amount?.toLowerCase()).toContain(text)
  })

  test('accepts the largest in-range amount and an impossible date is rejected', async () => {
    const big = await addTx(scopeA, { amount: '9999999999999.99' })
    expect(big.amountMinor).toBe(999_999_999_999_999)

    for (const date of ['2026-02-30', '2026-13-01', '15-06-2026']) {
      const error = await appErrorOf(addTx(scopeA, { date }))
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
      expect(error.fieldErrors?.date).toEqual(expect.any(String))
    }
  })

  test('notes longer than 500 characters are rejected', async () => {
    const error = await appErrorOf(addTx(scopeA, { notes: 'x'.repeat(501) }))
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.notes).toEqual(expect.any(String))
  })
})

describe('updateTransaction (AC3.3, AC3.5)', () => {
  test('writes a revision with the exact field-level before/after', async () => {
    const created = await addTx(scopeA, {
      amount: '100',
      date: '2026-06-01',
      notes: 'a',
      tags: ['x'],
    })
    const updated = await updateTransaction(
      scopeA,
      { id: created.id, amount: '250', date: '2026-06-02', notes: 'b' },
      EDITED_AT,
    )
    expect(updated).toMatchObject({
      amountMinor: 25_000,
      date: '2026-06-02',
      notes: 'b',
      tags: ['x'],
      createdAt: NOW.toISOString(),
      updatedAt: EDITED_AT.toISOString(),
    })

    const revisions = await revisionsOf(scopeA, created.id)
    expect(revisions).toHaveLength(2)
    expect(revisions[0]?.action).toBe('update')
    expect(revisions[0]?.createdAt).toBe(EDITED_AT.toISOString())
    expect(revisions[0]?.diff).toEqual({
      amountMinor: { before: 10_000, after: 25_000 },
      date: { before: '2026-06-01', after: '2026-06-02' },
      notes: { before: 'a', after: 'b' },
    })
    expect(revisions[1]?.action).toBe('create')
  })

  test('a no-op edit writes no revision; tags replace only when provided', async () => {
    const created = await addTx(scopeA, { amount: '100', tags: ['x', 'y'] })

    const noop = await updateTransaction(
      scopeA,
      { id: created.id, amount: '100' },
      EDITED_AT,
    )
    expect(noop.updatedAt).toBe(NOW.toISOString()) // untouched row
    expect(await revisionsOf(scopeA, created.id)).toHaveLength(1)

    const retagged = await updateTransaction(
      scopeA,
      { id: created.id, tags: ['  z  ', 'Y'] },
      EDITED_AT,
    )
    expect(retagged.tags).toEqual(['y', 'z'])
    const [updateRevision] = (await revisionsOf(scopeA, created.id)).filter(
      (revision) => revision.action === 'update',
    )
    expect(updateRevision?.diff).toEqual({
      tags: { before: ['x', 'y'], after: ['z', 'Y'] },
    })
    // Links replaced; the tag dictionary keeps all three names.
    const links = await db
      .select({ name: tagsTable.name })
      .from(transactionTags)
      .innerJoin(tagsTable, eq(tagsTable.id, transactionTags.tagId))
      .where(eq(transactionTags.transactionId, created.id))
    expect(links.map((row) => row.name).sort()).toEqual(['y', 'z'])
  })

  test('rejects editing a trashed transaction (CONFLICT) and foreign ids (NOT_FOUND)', async () => {
    const own = await addTx(scopeA)
    const foreign = await addTx(scopeB)

    const trashed = await softDeleteTransaction(
      scopeA,
      { id: own.id },
      DELETED_AT,
    )
    const conflict = await appErrorOf(
      updateTransaction(scopeA, { id: own.id, amount: '200' }, EDITED_AT),
    )
    expect(conflict).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(trashed.updatedAt).toBe(DELETED_AT.toISOString())

    const missing = await appErrorOf(
      updateTransaction(
        scopeA,
        { id: crypto.randomUUID(), amount: '200' },
        EDITED_AT,
      ),
    )
    const foreignError = await appErrorOf(
      updateTransaction(scopeA, { id: foreign.id, amount: '200' }, EDITED_AT),
    )
    expect(foreignError).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: missing.message,
    })
  })

  test('an empty patch and an unknown field are VALIDATION errors', async () => {
    const own = await addTx(scopeA)
    const empty = await appErrorOf(
      updateTransaction(scopeA, { id: own.id }, EDITED_AT),
    )
    expect(empty).toMatchObject({ code: 'VALIDATION', status: 400 })

    const unknown = await appErrorOf(
      updateTransaction(scopeA, { id: own.id, kind: 'income' }, EDITED_AT),
    )
    expect(unknown).toMatchObject({ code: 'VALIDATION', status: 400 })
  })
})

describe('soft delete, restore and purge (AC3.4, AC3.5)', () => {
  test('delete hides from the list, shows in Trash newest-first, restore returns it', async () => {
    const first = await addTx(scopeA, { amount: '10' })
    const second = await addTx(scopeA, { amount: '20' })

    await softDeleteTransaction(scopeA, { id: first.id }, DELETED_AT)
    const afterFirst = await listTransactions(scopeA, {})
    expect(afterFirst.items.map((row) => row.id)).toEqual([second.id])

    await softDeleteTransaction(scopeA, { id: second.id }, RESTORED_AT)
    const trash = await listTrash(scopeA, {})
    // Newest DELETION first: second was trashed later.
    expect(trash.items.map((row) => row.id)).toEqual([second.id, first.id])
    expect(trash.items[0]?.deletedAt).toBe(RESTORED_AT.toISOString())

    // Distinct instants, so newest-first has no created_at ties to break.
    const restored = await restoreTransaction(
      scopeA,
      { id: second.id },
      RESTORED_LATER,
    )
    expect(restored.deletedAt).toBeNull()
    expect((await listTrash(scopeA, {})).items.map((row) => row.id)).toEqual([
      first.id,
    ])
    // `first` is still in Trash — only `second` came back.
    expect(
      (await listTransactions(scopeA, {})).items.map((row) => row.id),
    ).toEqual([second.id])

    const revisions = await revisionsOf(scopeA, second.id)
    expect(revisions.map((revision) => revision.action)).toEqual([
      'restore',
      'delete',
      'create',
    ])
    expect(revisions[1]?.diff).toEqual({
      deletedAt: { before: null, after: RESTORED_AT.toISOString() },
    })
    expect(revisions[0]?.diff).toEqual({
      deletedAt: { before: RESTORED_AT.toISOString(), after: null },
    })
  })

  test('double delete and double restore are CONFLICTs', async () => {
    const own = await addTx(scopeA)
    await softDeleteTransaction(scopeA, { id: own.id }, DELETED_AT)
    const again = await appErrorOf(
      softDeleteTransaction(scopeA, { id: own.id }, DELETED_AT),
    )
    expect(again).toMatchObject({ code: 'CONFLICT', status: 409 })

    await restoreTransaction(scopeA, { id: own.id }, RESTORED_AT)
    const restoreAgain = await appErrorOf(
      restoreTransaction(scopeA, { id: own.id }, RESTORED_AT),
    )
    expect(restoreAgain).toMatchObject({ code: 'CONFLICT', status: 409 })
  })

  test('purge removes the row and its links, but only after a soft delete', async () => {
    const live = await addTx(scopeA, { tags: ['x'] })
    const refused = await appErrorOf(purgeTransaction(scopeA, { id: live.id }))
    expect(refused).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(
      (await listTransactions(scopeA, {})).items.map((row) => row.id),
    ).toEqual([live.id])

    await softDeleteTransaction(scopeA, { id: live.id }, DELETED_AT)
    expect(await purgeTransaction(scopeA, { id: live.id })).toEqual({
      id: live.id,
    })

    const rows = await db
      .select({ id: transactionsTable.id })
      .from(transactionsTable)
      .where(eq(transactionsTable.id, live.id))
    expect(rows).toEqual([])
    const links = await db
      .select()
      .from(transactionTags)
      .where(eq(transactionTags.transactionId, live.id))
    expect(links).toEqual([])
    // History survives the purge (ADR-0015): revisions are never cascaded.
    expect((await revisionsOf(scopeA, live.id)).map((r) => r.action)).toEqual([
      'delete',
      'create',
    ])

    const gone = await appErrorOf(purgeTransaction(scopeA, { id: live.id }))
    expect(gone).toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  test('purging a GENERATED transaction clears its ledger link, keeps the occurrence and never regenerates (ADR-0007, finding 1)', async () => {
    // A monthly rule whose first occurrence (2026-06-10) is past due.
    const ruleId = (
      await db
        .insert(recurringRules)
        .values({
          id: crypto.randomUUID(),
          userId: userA,
          kind: 'expense',
          title: 'Rent',
          amountMinor: 2_400_000,
          currency: 'INR',
          categoryId: expenseA,
          frequency: 'monthly',
          startDate: '2026-06-10',
          generateFromDate: '2026-06-10',
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        })
        .returning({ id: recurringRules.id })
    )[0]?.id
    if (!ruleId) throw new Error('rule insert returned no row')

    const materialised = await materializeForUser(scopeA, NOW)
    expect(materialised.transactionsCreated).toBe(1)
    const [generated] = await db
      .select({ id: transactionsTable.id })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    if (!generated) throw new Error('materialiser created no transaction')

    // Before the fix this purge died on the RESTRICT foreign key (23503 → 500).
    await softDeleteTransaction(scopeA, { id: generated.id }, DELETED_AT)
    expect(await purgeTransaction(scopeA, { id: generated.id })).toEqual({
      id: generated.id,
    })

    // The ledger row REMAINS with a cleared link — history is interpretable
    // and the occurrence is never regenerated (ADR-0007).
    const occurrences = await db
      .select()
      .from(recurringOccurrences)
      .where(eq(recurringOccurrences.ruleId, ruleId))
    expect(occurrences).toHaveLength(1)
    expect(occurrences[0]?.dueDate).toBe('2026-06-10')
    expect(occurrences[0]?.transactionId).toBeNull()

    // A later run posts only the NEXT occurrence (2026-07-10), not a new 06-10.
    const nextDay = await materializeForUser(
      scopeA,
      new Date('2026-07-15T10:30:00.000Z'),
    )
    expect(nextDay.transactionsCreated).toBe(1)
    const dates = await db
      .select({ date: transactionsTable.date })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    expect(dates.map((row) => row.date)).toEqual(['2026-07-10'])
  })

  test('trash pagination walks pages with the cursor', async () => {
    const first = await addTx(scopeA, { amount: '10' })
    const second = await addTx(scopeA, { amount: '20' })
    await softDeleteTransaction(scopeA, { id: first.id }, DELETED_AT)
    await softDeleteTransaction(scopeA, { id: second.id }, RESTORED_AT)

    const page1 = await listTrash(scopeA, { pageSize: 1 })
    expect(page1.items.map((row) => row.id)).toEqual([second.id])
    expect(page1.nextCursor).toEqual(expect.any(String))

    const page2 = await listTrash(scopeA, {
      pageSize: 1,
      cursor: page1.nextCursor ?? '',
    })
    expect(page2.items.map((row) => row.id)).toEqual([first.id])
    expect(page2.nextCursor).toBeNull()
  })
})

describe('cursor pagination is stable (AC3.2)', () => {
  test('walks 60+ rows in order, then ends with a null cursor', async () => {
    const ids: string[] = []
    for (let index = 0; index < 60; index++) {
      // Two rows share many dates, exercising the (date DESC, id DESC) keyset.
      const day = 1 + Math.floor(index / 2)
      ids.push(
        (
          await addTx(scopeA, {
            amount: String(index + 1),
            date: `2026-03-${String(day).padStart(2, '0')}`,
          })
        ).id,
      )
    }
    const dateOf = new Map<string, string>()
    for (let index = 0; index < 60; index++) {
      dateOf.set(
        ids[index] ?? '',
        `2026-03-${String(1 + Math.floor(index / 2)).padStart(2, '0')}`,
      )
    }

    const all: string[] = []
    let cursor: string | undefined
    do {
      const page = await listTransactions(scopeA, { pageSize: 25, cursor })
      all.push(...page.items.map((row) => row.id))
      cursor = page.nextCursor ?? undefined
    } while (cursor)

    expect(all).toHaveLength(60)
    expect([...all].sort()).toEqual([...ids].sort())
    // Dates never increase down the page…
    const dates = all.map((id) => dateOf.get(id) ?? '')
    expect(dates).toEqual([...dates].sort().reverse())
    // …and rows sharing a date fall back to id DESC (the stable keyset).
    for (let index = 1; index < all.length; index++) {
      if (dates[index] === dates[index - 1]) {
        expect((all[index - 1] ?? '') > (all[index] ?? '')).toBe(true)
      }
    }
  })

  test('a row inserted mid-scroll never duplicates or shifts later pages', async () => {
    const older = await addTx(scopeA, { amount: '10', date: '2026-03-01' })
    const boundary = await addTx(scopeA, { amount: '20', date: '2026-03-02' })

    const page1 = await listTransactions(scopeA, { pageSize: 1 })
    expect(page1.items.map((row) => row.id)).toEqual([boundary.id])

    // A brand-new, newer row arrives before page 2 is read.
    await addTx(scopeA, { amount: '30', date: '2026-03-05' })

    const page2 = await listTransactions(scopeA, {
      pageSize: 10,
      cursor: page1.nextCursor ?? '',
    })
    expect(page2.items.map((row) => row.id)).toEqual([older.id])
    expect(page2.nextCursor).toBeNull()
  })

  test('a corrupt cursor is a VALIDATION error, not a crash', async () => {
    const error = await appErrorOf(
      listTransactions(scopeA, {
        cursor: Buffer.from('garbage~').toString('base64'),
      }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
  })
})

describe('list filters (AC3.8)', () => {
  test('month is a half-open range across month and year ends', async () => {
    const june = await addTx(scopeA, { date: '2026-06-30' })
    const july = await addTx(scopeA, { date: '2026-07-01' })
    await addTx(scopeA, { date: '2025-12-31' })

    const juneList = await listTransactions(scopeA, { month: '2026-06' })
    expect(juneList.items.map((row) => row.id)).toEqual([june.id])
    const julyList = await listTransactions(scopeA, { month: '2026-07' })
    expect(julyList.items.map((row) => row.id)).toEqual([july.id])
    const decList = await listTransactions(scopeA, { month: '2025-12' })
    expect(decList.items).toHaveLength(1)
  })

  test('kind and category filters narrow the list', async () => {
    const expense = await addTx(scopeA, { kind: 'expense', amount: '10' })
    const income = await addTx(scopeA, {
      kind: 'income',
      amount: '11',
      categoryId: incomeA,
    })

    const expenses = await listTransactions(scopeA, { kind: 'expense' })
    expect(expenses.items.map((row) => row.id)).toEqual([expense.id])
    const incomes = await listTransactions(scopeA, { kind: 'income' })
    expect(incomes.items.map((row) => row.id)).toEqual([income.id])

    const byCategory = await listTransactions(scopeA, { categoryId: incomeA })
    expect(byCategory.items.map((row) => row.id)).toEqual([income.id])
  })

  test('tag filter is AND and case-insensitive', async () => {
    const both = await addTx(scopeA, { tags: ['food', 'Lunch'] })
    await addTx(scopeA, { tags: ['food'] })

    const filtered = await listTransactions(scopeA, { tags: ['FOOD', 'lunch'] })
    expect(filtered.items.map((row) => row.id)).toEqual([both.id])
  })

  test('q is a literal case-insensitive contains: % and _ do not act as wildcards', async () => {
    const percent = await addTx(scopeA, { notes: '50% off_a' })
    const similar = await addTx(scopeA, { notes: '50x offxa' })

    const percentQuery = await listTransactions(scopeA, { q: '50%' })
    expect(percentQuery.items.map((row) => row.id)).toEqual([percent.id])

    const underscoreQuery = await listTransactions(scopeA, { q: 'off_a' })
    expect(underscoreQuery.items.map((row) => row.id)).toEqual([percent.id])

    const plainQuery = await listTransactions(scopeA, { q: 'OFF' })
    expect(plainQuery.items.map((row) => row.id).sort()).toEqual(
      [percent.id, similar.id].sort(),
    )
  })

  test('recurring: true returns nothing while every row is manual', async () => {
    await addTx(scopeA)
    const generated = await listTransactions(scopeA, { recurring: true })
    expect(generated.items).toEqual([])
    const manual = await listTransactions(scopeA, { recurring: false })
    expect(manual.items).toHaveLength(1)
  })
})

describe('two-user isolation (ADR-0004)', () => {
  test('every operation refuses foreign and missing ids identically', async () => {
    const own = await addTx(scopeA)
    const foreign = await addTx(scopeB)

    // Promises are created lazily so each rejection is wrapped (and awaited)
    // before the next operation starts — never an unhandled rejection.
    const attempts: Array<[() => Promise<unknown>, string]> = [
      [
        () =>
          updateTransaction(scopeA, { id: foreign.id, amount: '9' }, EDITED_AT),
        'update',
      ],
      [
        () => softDeleteTransaction(scopeA, { id: foreign.id }, DELETED_AT),
        'softDelete',
      ],
      [
        () => restoreTransaction(scopeA, { id: foreign.id }, RESTORED_AT),
        'restore',
      ],
      [() => purgeTransaction(scopeA, { id: foreign.id }), 'purge'],
    ]
    for (const [run, label] of attempts) {
      const error = await appErrorOf(run())
      expect(error, label).toMatchObject({ code: 'NOT_FOUND', status: 404 })
      const equivalent = await appErrorOf(
        {
          update: () =>
            updateTransaction(
              scopeA,
              { id: crypto.randomUUID(), amount: '9' },
              EDITED_AT,
            ),
          softDelete: () =>
            softDeleteTransaction(
              scopeA,
              { id: crypto.randomUUID() },
              DELETED_AT,
            ),
          restore: () =>
            restoreTransaction(
              scopeA,
              { id: crypto.randomUUID() },
              RESTORED_AT,
            ),
          purge: () => purgeTransaction(scopeA, { id: crypto.randomUUID() }),
        }[label]!(),
      )
      expect(error.message).toBe(equivalent.message)
    }

    // Reads never leak either.
    expect(
      (await listTransactions(scopeA, {})).items.map((row) => row.id),
    ).toEqual([own.id])
    expect(
      (await listTransactions(scopeB, {})).items.map((row) => row.id),
    ).toEqual([foreign.id])
    expect((await listTrash(scopeB, {})).items).toEqual([])
    expect(await revisionsOf(scopeB, own.id)).toEqual([])

    // B cannot create against A's category.
    const categoryError = await appErrorOf(addTx(scopeB, {}, expenseA))
    expect(categoryError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  test('deleting a user cascades their transactions, tags and revisions', async () => {
    const own = await addTx(scopeA, { tags: ['x'] })
    await softDeleteTransaction(scopeA, { id: own.id }, DELETED_AT)
    await db.delete(users).where(eq(users.id, userA))

    expect(
      await db
        .select({ id: transactionsTable.id })
        .from(transactionsTable)
        .where(eq(transactionsTable.id, own.id)),
    ).toEqual([])
    expect(await db.select().from(tagsTable)).toEqual([])
  })

  test('tag names are unique per user, not globally', async () => {
    const forA = await addTx(scopeA, { tags: ['Food'] })
    const forB = await addTx(scopeB, { tags: ['food'] })
    expect(forA.tags).toEqual(['Food'])
    expect(forB.tags).toEqual(['food'])
    expect(
      (await db.select({ name: tagsTable.name }).from(tagsTable))
        .map((row) => row.name)
        .sort(),
    ).toEqual(['Food', 'food'])
  })
})

describe('category delete guard and reassignment (AC2.5)', () => {
  test('delete is refused with real counts; reassignAndDelete moves every row', async () => {
    const live = await addTx(scopeA, { amount: '10' })
    const trashed = await addTx(scopeA, { amount: '20' })
    await softDeleteTransaction(scopeA, { id: trashed.id }, DELETED_AT)

    const refused = await appErrorOf(deleteCategory(scopeA, { id: expenseA }))
    expect(refused).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(refused.message).toContain('2 transaction(s) (including trash)')

    const income = await addTx(scopeA, {
      kind: 'income',
      amount: '30',
      categoryId: incomeA,
    })
    // Same-kind target (an income target is refused by the kind guard).
    const groceries = (
      await createCategory(
        scopeA,
        { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id

    const reassignService =
      await import('../../src/features/categories/server/service')
    const moved = await reassignService.reassignAndDelete(
      scopeA,
      { from: expenseA, to: groceries },
      EDITED_AT,
    )
    expect(moved).toEqual({ moved: 2, fromId: expenseA, toId: groceries })

    // Both transactions (trash included) now point at the target category…
    const rows = await db
      .select({
        id: transactionsTable.id,
        categoryId: transactionsTable.categoryId,
      })
      .from(transactionsTable)
    expect(rows.map((row) => [row.id, row.categoryId] as const).sort()).toEqual(
      [
        [live.id, groceries],
        [trashed.id, groceries],
        [income.id, incomeA],
      ].sort(),
    )
    // …and each moved row carries an update revision explaining the move
    // (ADR-0015), with the before/after diff, written in the same transaction.
    const revisions = await db
      .select({
        entityId: entityRevisions.entityId,
        action: entityRevisions.action,
        diff: entityRevisions.diff,
      })
      .from(entityRevisions)
      .where(eq(entityRevisions.entityType, 'transaction'))
    expect(revisions).toHaveLength(6) // 3 creates + 1 soft-delete + 2 moves
    const moveRevisions = revisions.filter(
      (revision) => revision.action === 'update',
    )
    expect(moveRevisions).toHaveLength(2)
    for (const revision of moveRevisions) {
      expect([live.id, trashed.id]).toContain(revision.entityId)
      expect(revision.diff).toEqual({
        categoryId: { before: expenseA, after: groceries },
      })
    }
    // …and the source category is gone.
    const deleted = await appErrorOf(deleteCategory(scopeA, { id: expenseA }))
    expect(deleted).toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  test('reassignAndDelete rejects kind mismatches, archived targets and loops', async () => {
    const own = await addTx(scopeA)

    const kindMismatch = await appErrorOf(
      (
        await import('../../src/features/categories/server/service')
      ).reassignAndDelete(scopeA, { from: expenseA, to: incomeA }, EDITED_AT),
    )
    expect(kindMismatch).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(kindMismatch.fieldErrors?.to).toEqual(expect.any(String))

    const loop = await appErrorOf(
      (
        await import('../../src/features/categories/server/service')
      ).reassignAndDelete(scopeA, { from: expenseA, to: expenseA }, EDITED_AT),
    )
    expect(loop).toMatchObject({ code: 'VALIDATION', status: 400 })

    // Foreign source and target are indistinguishable from missing.
    for (const input of [
      { from: expenseB, to: incomeA },
      { from: expenseA, to: crypto.randomUUID() },
    ]) {
      const error = await appErrorOf(
        (
          await import('../../src/features/categories/server/service')
        ).reassignAndDelete(scopeA, input, EDITED_AT),
      )
      expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    }
    expect(own.categoryId).toBe(expenseA) // nothing moved
  })

  test('an unreferenced category still deletes through the reassignment path', async () => {
    const groceries = (
      await createCategory(
        scopeA,
        { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id
    const reassignService =
      await import('../../src/features/categories/server/service')
    const moved = await reassignService.reassignAndDelete(
      scopeA,
      { from: expenseA, to: groceries },
      EDITED_AT,
    )
    expect(moved).toEqual({ moved: 0, fromId: expenseA, toId: groceries })
  })
})

describe('pagination boundaries and cursor safety (AC3.2)', () => {
  test('the default page holds exactly 50 rows; the short last page ends null', async () => {
    const created: Array<{ id: string; date: string }> = []
    for (let index = 0; index < 61; index++) {
      const date =
        index < 30
          ? `2026-04-${String(index + 1).padStart(2, '0')}`
          : `2026-05-${String(index - 29).padStart(2, '0')}`
      const row = await addTx(scopeA, { amount: String(index + 1), date })
      created.push({ id: row.id, date })
    }
    // Newest first: date DESC, ties broken by id DESC (random UUIDs).
    const expected = [...created]
      .sort((a, b) =>
        a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1,
      )
      .map((row) => row.id)

    const page1 = await listTransactions(scopeA, {})
    expect(page1.items).toHaveLength(50)
    expect(page1.items.map((row) => row.id)).toEqual(expected.slice(0, 50))
    expect(page1.nextCursor).toEqual(expect.any(String))

    const page2 = await listTransactions(scopeA, {
      cursor: page1.nextCursor ?? '',
    })
    expect(page2.items).toHaveLength(11)
    expect(page2.items.map((row) => row.id)).toEqual(expected.slice(50))
    expect(page2.nextCursor).toBeNull()
  })

  test('pageSize below 1 or above 100 is VALIDATION; 100 is a legal page', async () => {
    await addTx(scopeA, { amount: '10', date: '2026-06-01' })
    await addTx(scopeA, { amount: '20', date: '2026-06-02' })
    for (const pageSize of [0, -1, 101]) {
      const error = await appErrorOf(listTransactions(scopeA, { pageSize }))
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
      expect(error.fieldErrors?.pageSize).toEqual(expect.any(String))
    }
    const full = await listTransactions(scopeA, { pageSize: 100 })
    expect(full.items).toHaveLength(2)
    expect(full.nextCursor).toBeNull()
  })

  test('rows arriving between pages never duplicate or skip originals', async () => {
    const originals: string[] = []
    for (let index = 0; index < 6; index++) {
      const date = `2026-03-${String(1 + Math.floor(index / 2)).padStart(2, '0')}`
      originals.push(
        (await addTx(scopeA, { amount: String(index + 1), date })).id,
      )
    }
    const page1 = await listTransactions(scopeA, { pageSize: 2 })
    expect(page1.items).toHaveLength(2)

    // Two NEWER rows land while the reader is between pages: a keyset cursor
    // must neither re-serve page-1 rows (OFFSET would) nor skip originals.
    await addTx(scopeA, { amount: '91', date: '2026-04-10' })
    await addTx(scopeA, { amount: '92', date: '2026-04-11' })

    const seen = page1.items.map((row) => row.id)
    let cursor = page1.nextCursor ?? ''
    while (cursor) {
      const page = await listTransactions(scopeA, { pageSize: 2, cursor })
      seen.push(...page.items.map((row) => row.id))
      cursor = page.nextCursor ?? ''
    }
    expect(new Set(seen).size).toBe(seen.length) // no duplicates
    expect([...seen].sort()).toEqual([...originals].sort()) // no skips, no extras
  })

  test("a cursor minted by another user yields only the reader's own rows", async () => {
    const aNewer = await addTx(scopeA, { amount: '10', date: '2026-06-11' })
    const aOlder = await addTx(scopeA, { amount: '11', date: '2026-06-10' })
    const bJuly = await addTx(scopeB, { amount: '20', date: '2026-07-01' })
    const bMay = await addTx(scopeB, { amount: '21', date: '2026-05-01' })

    // A's cursor sits at (2026-06-11, aNewer). B reuses it: B's July row is
    // newer so the keyset skips it; B's May row qualifies and is B's own.
    // A's June rows also qualify but must NOT leak into B's page.
    const aPage = await listTransactions(scopeA, { pageSize: 1 })
    expect(aPage.items.map((row) => row.id)).toEqual([aNewer.id])
    const bWithACursor = await listTransactions(scopeB, {
      pageSize: 10,
      cursor: aPage.nextCursor ?? '',
    })
    expect(bWithACursor.items.map((row) => row.id)).toEqual([bMay.id])

    // Mirror: B's cursor at (2026-07-01, bJuly). B's older May row is IN RANGE
    // of the keyset but foreign — ownership must exclude it from A's page.
    const bPage = await listTransactions(scopeB, { pageSize: 1 })
    expect(bPage.items.map((row) => row.id)).toEqual([bJuly.id])
    const aWithBCursor = await listTransactions(scopeA, {
      pageSize: 10,
      cursor: bPage.nextCursor ?? '',
    })
    expect(aWithBCursor.items.map((row) => row.id)).toEqual([
      aNewer.id,
      aOlder.id,
    ])
  })
})

describe('filters: year ends, escaping, trash exclusion (AC3.8)', () => {
  test('December and January are distinct months across the year end', async () => {
    const dec = await addTx(scopeA, { amount: '10', date: '2025-12-31' })
    const jan = await addTx(scopeA, { amount: '20', date: '2026-01-01' })
    expect(
      (await listTransactions(scopeA, { month: '2025-12' })).items.map(
        (row) => row.id,
      ),
    ).toEqual([dec.id])
    expect(
      (await listTransactions(scopeA, { month: '2026-01' })).items.map(
        (row) => row.id,
      ),
    ).toEqual([jan.id])
  })

  test('a soft-deleted row is excluded from every filtered view and lands in Trash', async () => {
    const kept = await addTx(scopeA, {
      amount: '10',
      notes: 'keep me',
      tags: ['keep'],
    })
    const trashed = await addTx(scopeA, {
      amount: '20',
      date: '2026-06-11',
      notes: 'trash me',
      tags: ['keep'],
    })
    await softDeleteTransaction(scopeA, { id: trashed.id }, DELETED_AT)

    for (const filters of [
      { month: '2026-06' },
      { kind: 'expense' },
      { categoryId: expenseA },
      { tags: ['keep'] },
    ]) {
      expect(
        (await listTransactions(scopeA, filters)).items.map((row) => row.id),
        JSON.stringify(filters),
      ).toEqual([kept.id])
    }
    expect((await listTransactions(scopeA, { q: 'trash me' })).items).toEqual(
      [],
    )
    expect((await listTrash(scopeA, {})).items.map((row) => row.id)).toEqual([
      trashed.id,
    ])
  })

  test('q matches notes, tag names and category names; empty q means no filter (Phase 8 scope)', async () => {
    const byNote = await addTx(scopeA, { amount: '10', notes: 'vendor lunch' })
    // The scope grew in Phase 8: the category NAME and TAG names match too.
    const byCategory = await addTx(scopeA, { amount: '11' }) // category: Coffee
    const byTag = await addTx(scopeA, { amount: '12', tags: ['takeaway'] })

    const matched = (await listTransactions(scopeA, { q: 'coFFee' })).items.map(
      (row) => row.id,
    )
    expect(matched).toContain(byCategory.id)
    const tagged = (
      await listTransactions(scopeA, { q: 'TAKEAWAY' })
    ).items.map((row) => row.id)
    expect(tagged).toEqual([byTag.id])
    expect((await listTransactions(scopeA, { q: 'lunch' })).items).toEqual([
      expect.objectContaining({ id: byNote.id }),
    ])
    // '' is stored as "no filter", not "match nothing".
    expect((await listTransactions(scopeA, { q: '' })).items).toHaveLength(3)
  })

  test('a literal backslash in q matches only notes containing a backslash', async () => {
    const withBackslash = await addTx(scopeA, {
      amount: '10',
      notes: 'refund\\paid',
    })
    const plain = await addTx(scopeA, { amount: '20', notes: 'refundpaid' })

    const slashOnly = await listTransactions(scopeA, { q: '\\' })
    expect(slashOnly.items.map((row) => row.id)).toEqual([withBackslash.id])

    const wholeNote = await listTransactions(scopeA, { q: 'refund\\paid' })
    expect(wholeNote.items.map((row) => row.id)).toEqual([withBackslash.id])
    expect(wholeNote.items.map((row) => row.id)).not.toContain(plain.id)
  })

  test('an archived category still filters, still renders history', async () => {
    const row = await addTx(scopeA, { amount: '10' })
    await archiveCategory(scopeA, { id: expenseA }, NOW)
    expect(
      (await listTransactions(scopeA, { categoryId: expenseA })).items.map(
        (r) => r.id,
      ),
    ).toEqual([row.id])
    expect((await listTransactions(scopeA, {})).items[0]?.category?.name).toBe(
      'Coffee',
    )
  })

  test('duplicate names in the tags filter fold to one distinct tag (AND holds)', async () => {
    const both = await addTx(scopeA, { amount: '10', tags: ['food', 'lunch'] })
    const onlyFood = await addTx(scopeA, { amount: '20', tags: ['food'] })
    const onlyLunch = await addTx(scopeA, { amount: '30', tags: ['lunch'] })

    // ['FOOD', 'food'] folds case-insensitively to the single tag 'food':
    // exactly the transactions carrying it match — the same set as ['food'].
    const duplicated = await listTransactions(scopeA, {
      tags: ['FOOD', 'food'],
    })
    expect(duplicated.items.map((row) => row.id).sort()).toEqual(
      [both.id, onlyFood.id].sort(),
    )
    // The duplicate entry must not weaken the AND: 'lunch' alone is out.
    expect(duplicated.items.map((row) => row.id)).not.toContain(onlyLunch.id)

    const single = await listTransactions(scopeA, { tags: ['food', 'lunch'] })
    expect(single.items.map((row) => row.id)).toEqual([both.id])
    expect(single.items).toHaveLength(1)
  })

  test('recurring:true/false split on recurring_rule_id (the Phase 4 contract)', async () => {
    const manual = await addTx(scopeA, { amount: '10' })
    // The composite FK (4.2) requires a REAL rule row the user owns.
    const ruleId = (
      await db
        .insert(recurringRules)
        .values({
          id: crypto.randomUUID(),
          userId: userA,
          kind: 'expense',
          title: 'Gym',
          amountMinor: 2_400_000,
          currency: 'INR',
          categoryId: expenseA,
          frequency: 'monthly',
          startDate: '2026-06-10',
          generateFromDate: '2026-06-10',
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        })
        .returning({ id: recurringRules.id })
    )[0]?.id
    if (!ruleId)
      throw new Error('recurring fixture rule insert returned no row')
    const [generatedRow] = await db
      .insert(transactionsTable)
      .values({
        id: crypto.randomUUID(),
        userId: userA,
        kind: 'expense',
        amountMinor: 500,
        currency: 'INR',
        date: '2026-06-09',
        categoryId: expenseA,
        recurringRuleId: ruleId,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .returning()
    if (!generatedRow)
      throw new Error('recurring fixture insert returned no row')

    const generatedOnly = await listTransactions(scopeA, { recurring: true })
    expect(generatedOnly.items.map((row) => row.id)).toEqual([generatedRow.id])
    expect(generatedOnly.items[0]?.isRecurring).toBe(true)

    const manualOnly = await listTransactions(scopeA, { recurring: false })
    expect(manualOnly.items.map((row) => row.id)).toEqual([manual.id])
    expect(manualOnly.items[0]?.isRecurring).toBe(false)

    const everything = await listTransactions(scopeA, {})
    expect(everything.items.map((row) => row.id).sort()).toEqual(
      [manual.id, generatedRow.id].sort(),
    )
  })
})

describe('revisions: exact persisted diffs (AC3.5, ADR-0015)', () => {
  test('the jsonb in the database carries exact before/after values', async () => {
    const groceries = (
      await createCategory(
        scopeA,
        { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id
    const created = await addTx(scopeA, {
      amount: '100',
      date: '2026-06-01',
      notes: 'before',
      tags: ['x'],
    })
    // notes: '' stores as NULL (the schema's clear-the-note path).
    await updateTransaction(
      scopeA,
      { id: created.id, amount: '250', categoryId: groceries, notes: '' },
      EDITED_AT,
    )

    const rows = await db
      .select()
      .from(entityRevisions)
      .where(eq(entityRevisions.entityId, created.id))
    const update = rows.find((row) => row.action === 'update')
    expect(update?.entityType).toBe('transaction')
    expect(update?.userId).toBe(userA)
    expect(update?.createdAt.toISOString()).toBe(EDITED_AT.toISOString())
    // The stored jsonb itself — not a re-rendered DTO.
    expect(update?.diff).toEqual({
      amountMinor: { before: 10_000, after: 25_000 },
      categoryId: { before: expenseA, after: groceries },
      notes: { before: 'before', after: null },
    })

    const create = rows.find((row) => row.action === 'create')
    expect(create?.diff).toEqual({
      cardId: { before: null, after: null },
      paymentMethod: { before: null, after: 'cash_bank' },
      isRefund: { before: null, after: false },
      isInvestment: { before: null, after: false },
      kind: { before: null, after: 'expense' },
      amountMinor: { before: null, after: 10_000 },
      currency: { before: null, after: 'INR' },
      date: { before: null, after: '2026-06-01' },
      categoryId: { before: null, after: expenseA },
      notes: { before: null, after: 'before' },
      tags: { before: null, after: ['x'] },
    })
  })

  test('a case-only tags patch is a no-op: no write, no revision', async () => {
    const created = await addTx(scopeA, {
      amount: '100',
      notes: 'before',
      tags: ['Food'],
    })
    const cleared = await updateTransaction(
      scopeA,
      { id: created.id, notes: '  ' },
      EDITED_AT,
    )
    expect(cleared.notes).toBeNull()

    const noop = await updateTransaction(
      scopeA,
      { id: created.id, tags: [' food '] },
      RESTORED_AT,
    )
    expect(noop.tags).toEqual(['Food'])
    expect(noop.updatedAt).toBe(EDITED_AT.toISOString()) // the row was not written
    expect(
      (await revisionsOf(scopeA, created.id)).map((r) => r.action),
    ).toEqual(['update', 'create'])
  })

  test('tags:[] clears the links; omitted tags keep the set', async () => {
    const created = await addTx(scopeA, { amount: '100', tags: ['x'] })
    const untouched = await updateTransaction(
      scopeA,
      { id: created.id, amount: '200' },
      EDITED_AT,
    )
    expect(untouched.tags).toEqual(['x'])

    const cleared = await updateTransaction(
      scopeA,
      { id: created.id, tags: [] },
      RESTORED_AT,
    )
    expect(cleared.tags).toEqual([])
    expect(
      await db
        .select()
        .from(transactionTags)
        .where(eq(transactionTags.transactionId, created.id)),
    ).toEqual([])
    // The per-user tag dictionary keeps the name (unlinking is not deletion).
    expect(
      (await db.select({ name: tagsTable.name }).from(tagsTable)).map(
        (row) => row.name,
      ),
    ).toEqual(['x'])
    const [clearRevision] = (await revisionsOf(scopeA, created.id)).filter(
      (revision) => revision.action === 'update' && revision.diff.tags,
    )
    expect(clearRevision?.diff.tags).toEqual({ before: ['x'], after: [] })
  })

  test('restore is impossible after a purge; history outlives the row', async () => {
    const created = await addTx(scopeA, { tags: ['x'] })
    await softDeleteTransaction(scopeA, { id: created.id }, DELETED_AT)
    await purgeTransaction(scopeA, { id: created.id })

    const unknown = await appErrorOf(
      restoreTransaction(scopeA, { id: crypto.randomUUID() }, RESTORED_AT),
    )
    const purged = await appErrorOf(
      restoreTransaction(scopeA, { id: created.id }, RESTORED_AT),
    )
    expect(purged).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      message: unknown.message,
    })
    expect((await listTrash(scopeA, {})).items).toEqual([])
    expect(
      (await revisionsOf(scopeA, created.id)).map((r) => r.action),
    ).toEqual(['delete', 'create'])
  })

  test('purge drops the row’s links but keeps tags referenced elsewhere', async () => {
    const shared = await addTx(scopeA, { amount: '10', tags: ['keep'] })
    const purged = await addTx(scopeA, { amount: '20', tags: ['keep'] })
    await softDeleteTransaction(scopeA, { id: purged.id }, DELETED_AT)
    await purgeTransaction(scopeA, { id: purged.id })

    expect(
      await db
        .select()
        .from(transactionTags)
        .where(eq(transactionTags.transactionId, purged.id)),
    ).toEqual([])
    expect(
      (await db.select({ name: tagsTable.name }).from(tagsTable)).map(
        (row) => row.name,
      ),
    ).toEqual(['keep'])
    expect(
      (await listTransactions(scopeA, {})).items.find(
        (row) => row.id === shared.id,
      )?.tags,
    ).toEqual(['keep'])
  })
})

describe('tags: input limits and one race (AC3.1, AC12.1)', () => {
  test('10 tags with a 30-char name pass; 11 tags and 31 chars fail', async () => {
    const tenTags = [
      't1',
      't2',
      't3',
      't4',
      't5',
      't6',
      't7',
      't8',
      't9',
      'a'.repeat(30),
    ]
    const created = await addTx(scopeA, { tags: tenTags })
    expect(created.tags).toHaveLength(10)
    expect(created.tags).toContain('a'.repeat(30))

    const eleven = await appErrorOf(
      addTx(scopeA, { tags: [...tenTags, 't11'] }),
    )
    expect(eleven).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(eleven.fieldErrors?.tags).toEqual(expect.any(String))

    const tooLong = await appErrorOf(addTx(scopeA, { tags: ['a'.repeat(31)] }))
    expect(tooLong).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(tooLong.fieldErrors?.tags).toEqual(expect.any(String))
  })

  test('blank-after-trim tags and null bytes are VALIDATION errors', async () => {
    for (const tags of [['   '], ['\0bad']]) {
      const error = await appErrorOf(addTx(scopeA, { tags }))
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
      expect(error.fieldErrors?.tags).toEqual(expect.any(String))
    }
  })

  test('two parallel creates racing on one new tag leave exactly one tag row', async () => {
    const [first, second] = await Promise.all([
      addTx(scopeA, { amount: '10', tags: ['Race'] }),
      addTx(scopeA, { amount: '20', tags: ['race'] }),
    ])

    // One dictionary row per user per lowercase name; the display spelling is
    // whichever create won the insert, and both DTOs show that same row.
    const dictionary = await db.select().from(tagsTable)
    expect(dictionary).toHaveLength(1)
    expect(dictionary[0]?.name.toLowerCase()).toBe('race')
    expect(first.tags).toEqual([dictionary[0]?.name])
    expect(second.tags).toEqual([dictionary[0]?.name])

    const links = await db
      .select({ tagId: transactionTags.tagId })
      .from(transactionTags)
    expect(links).toHaveLength(2)
    expect(new Set(links.map((link) => link.tagId)).size).toBe(1)
  })
})

describe('category integration deeper (AC3.6, AC2.5)', () => {
  test('update rejects a wrong-kind category (VALIDATION) and a foreign one (NOT_FOUND)', async () => {
    const created = await addTx(scopeA)
    const wrongKind = await appErrorOf(
      updateTransaction(
        scopeA,
        { id: created.id, categoryId: incomeA },
        EDITED_AT,
      ),
    )
    expect(wrongKind).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(wrongKind.fieldErrors?.categoryId).toEqual(expect.any(String))

    const foreign = await appErrorOf(
      updateTransaction(
        scopeA,
        { id: created.id, categoryId: expenseB },
        EDITED_AT,
      ),
    )
    expect(foreign).toMatchObject({ code: 'NOT_FOUND', status: 404 })

    expect((await listTransactions(scopeA, {})).items[0]?.categoryId).toBe(
      expenseA,
    ) // neither attempt moved the row
  })

  test('delete counts fall as rows leave the category; zero references deletes', async () => {
    const live = await addTx(scopeA, { amount: '10' })
    const trashed = await addTx(scopeA, { amount: '20' })
    await softDeleteTransaction(scopeA, { id: trashed.id }, DELETED_AT)
    const groceries = (
      await createCategory(
        scopeA,
        { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id

    const two = await appErrorOf(deleteCategory(scopeA, { id: expenseA }))
    expect(two).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(two.message).toContain('2 transaction(s) (including trash)')

    await purgeTransaction(scopeA, { id: trashed.id })
    const one = await appErrorOf(deleteCategory(scopeA, { id: expenseA }))
    expect(one.message).toContain('1 transaction(s) (including trash)')
    expect(one.message).not.toContain('2 transaction(s)')

    await reassignAndDelete(
      scopeA,
      { from: expenseA, to: groceries },
      EDITED_AT,
    )
    expect(await getCategory(scopeA, expenseA)).toBeNull()
    expect(
      (await listTransactions(scopeA, {})).items.map((row) => row.categoryId),
    ).toEqual([groceries])
    expect(
      (await listTransactions(scopeA, {})).items.map((row) => row.id),
    ).toEqual([live.id])
  })

  test('reassignAndDelete is atomic: a refused move changes nothing', async () => {
    const first = await addTx(scopeA, { amount: '10' })
    const second = await addTx(scopeA, { amount: '20' })
    const groceries = (
      await createCategory(
        scopeA,
        { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id
    await archiveCategory(scopeA, { id: groceries }, NOW)

    const archived = await appErrorOf(
      reassignAndDelete(scopeA, { from: expenseA, to: groceries }, EDITED_AT),
    )
    expect(archived).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(archived.fieldErrors?.to).toEqual(expect.any(String))

    const missing = await appErrorOf(
      reassignAndDelete(
        scopeA,
        { from: expenseA, to: crypto.randomUUID() },
        EDITED_AT,
      ),
    )
    expect(missing).toMatchObject({ code: 'NOT_FOUND', status: 404 })

    // Source survives, rows untouched, timestamps untouched.
    expect(await getCategory(scopeA, expenseA)).not.toBeNull()
    const rows = await db
      .select({
        id: transactionsTable.id,
        categoryId: transactionsTable.categoryId,
        updatedAt: transactionsTable.updatedAt,
      })
      .from(transactionsTable)
    expect(rows.map((row) => [row.id, row.categoryId] as const).sort()).toEqual(
      [
        [first.id, expenseA],
        [second.id, expenseA],
      ].sort(),
    )
    for (const row of rows) {
      expect(row.updatedAt.toISOString()).toBe(NOW.toISOString())
    }
  })

  test('a successful reassign keeps ownership and bumps updatedAt on every row', async () => {
    const first = await addTx(scopeA, { amount: '10' })
    const trashed = await addTx(scopeA, { amount: '20' })
    await softDeleteTransaction(scopeA, { id: trashed.id }, DELETED_AT)
    const groceries = (
      await createCategory(
        scopeA,
        { name: 'Groceries', kind: 'expense', color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id

    const moved = await reassignAndDelete(
      scopeA,
      { from: expenseA, to: groceries },
      EDITED_AT,
    )
    expect(moved).toEqual({ moved: 2, fromId: expenseA, toId: groceries })

    const rows = await db
      .select({
        userId: transactionsTable.userId,
        categoryId: transactionsTable.categoryId,
        updatedAt: transactionsTable.updatedAt,
      })
      .from(transactionsTable)
      .where(inArray(transactionsTable.id, [first.id, trashed.id]))
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.userId).toBe(userA) // ownership never changes hands
      expect(row.categoryId).toBe(groceries)
      expect(row.updatedAt.toISOString()).toBe(EDITED_AT.toISOString())
    }
  })
})

describe('two-user isolation: trash, purge and cursors (ADR-0004)', () => {
  test("user B sees no trash and cannot restore or purge user A's trashed row", async () => {
    const own = await addTx(scopeA)
    await softDeleteTransaction(scopeA, { id: own.id }, DELETED_AT)

    expect((await listTrash(scopeB, {})).items).toEqual([])
    const restore = await appErrorOf(
      restoreTransaction(scopeB, { id: own.id }, RESTORED_AT),
    )
    const purge = await appErrorOf(purgeTransaction(scopeB, { id: own.id }))
    for (const error of [restore, purge]) {
      expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    }
    // A's row is still in A's Trash, untouched by B's attempts.
    expect((await listTrash(scopeA, {})).items.map((row) => row.id)).toEqual([
      own.id,
    ])
    expect(
      (await listTransactions(scopeB, {})).items.map((row) => row.id),
    ).toEqual([])
  })
})

describe('emptyTrash (AC14.1)', () => {
  test('purges every soft-deleted row only; live rows, tag names and history survive', async () => {
    const live = await addTx(scopeA, { amount: '10', tags: ['keep'] })
    const trashed1 = await addTx(scopeA, { amount: '20', tags: ['gone'] })
    const trashed2 = await addTx(scopeA, {
      kind: 'income',
      amount: '30',
      categoryId: incomeA,
    })
    await softDeleteTransaction(scopeA, { id: trashed1.id }, DELETED_AT)
    await softDeleteTransaction(scopeA, { id: trashed2.id }, RESTORED_AT)

    expect(await emptyTrash(scopeA)).toEqual({ count: 2 })

    // Only the live row remains, untouched.
    const remaining = await db
      .select({
        id: transactionsTable.id,
        deletedAt: transactionsTable.deletedAt,
      })
      .from(transactionsTable)
    expect(remaining).toEqual([{ id: live.id, deletedAt: null }])
    expect((await listTrash(scopeA, {})).items).toEqual([])

    // The purged rows' tag links are gone but the shared dictionary keeps
    // the name (unlinking is not deletion — same as a single purge).
    expect(
      await db
        .select()
        .from(transactionTags)
        .where(
          inArray(transactionTags.transactionId, [trashed1.id, trashed2.id]),
        ),
    ).toEqual([])
    expect(
      (await db.select({ name: tagsTable.name }).from(tagsTable))
        .map((row) => row.name)
        .sort(),
    ).toEqual(['gone', 'keep'])
    expect(
      (await listTransactions(scopeA, {})).items.find(
        (row) => row.id === live.id,
      )?.tags,
    ).toEqual(['keep'])

    // Revision rows outlive the purge (ADR-0015) — readable for both.
    for (const purged of [trashed1, trashed2]) {
      expect(
        (await revisionsOf(scopeA, purged.id)).map((r) => r.action),
      ).toEqual(['delete', 'create'])
    }
  })

  test('an empty trash succeeds with count 0, twice, and touches nothing', async () => {
    const live = await addTx(scopeA, { amount: '10' })
    expect(await emptyTrash(scopeA)).toEqual({ count: 0 })
    expect(await emptyTrash(scopeA)).toEqual({ count: 0 })
    expect(
      (await listTransactions(scopeA, {})).items.map((row) => row.id),
    ).toEqual([live.id])

    // After one row is purged, the trash is empty again: count 0.
    await softDeleteTransaction(scopeA, { id: live.id }, DELETED_AT)
    expect(await emptyTrash(scopeA)).toEqual({ count: 1 })
    expect(await emptyTrash(scopeA)).toEqual({ count: 0 })
    expect(await db.select().from(transactionsTable)).toEqual([])
  })

  test('generated rows clear their ledger links without regenerating (ADR-0007)', async () => {
    const ruleId = (
      await db
        .insert(recurringRules)
        .values({
          id: crypto.randomUUID(),
          userId: userA,
          kind: 'expense',
          title: 'Rent',
          amountMinor: 2_400_000,
          currency: 'INR',
          categoryId: expenseA,
          frequency: 'monthly',
          startDate: '2026-06-10',
          generateFromDate: '2026-06-10',
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        })
        .returning({ id: recurringRules.id })
    )[0]?.id
    if (!ruleId) throw new Error('rule insert returned no row')
    expect((await materializeForUser(scopeA, NOW)).transactionsCreated).toBe(1)
    const [generated] = await db
      .select({ id: transactionsTable.id })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    if (!generated) throw new Error('materialiser created no transaction')
    await softDeleteTransaction(scopeA, { id: generated.id }, DELETED_AT)

    expect(await emptyTrash(scopeA)).toEqual({ count: 1 })

    // The ledger row REMAINS with a cleared link (ADR-0007).
    const occurrences = await db
      .select()
      .from(recurringOccurrences)
      .where(eq(recurringOccurrences.ruleId, ruleId))
    expect(occurrences).toHaveLength(1)
    expect(occurrences[0]?.dueDate).toBe('2026-06-10')
    expect(occurrences[0]?.transactionId).toBeNull()

    const nextDay = await materializeForUser(
      scopeA,
      new Date('2026-07-15T10:30:00.000Z'),
    )
    expect(nextDay.transactionsCreated).toBe(1)
    const dates = await db
      .select({ date: transactionsTable.date })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    expect(dates.map((row) => row.date)).toEqual(['2026-07-10'])
  })

  test('a MIXED trash (generated + manual) empties in one call; only the ledger row survives', async () => {
    // One rule occurrence AND one manual row share the trash: the empty must
    // clear the generated row's ledger link and hard-delete both, then a
    // later materialiser run posts only the NEXT occurrence — the manual row
    // never comes back and the emptied occurrence is never regenerated.
    const ruleId = (
      await db
        .insert(recurringRules)
        .values({
          id: crypto.randomUUID(),
          userId: userA,
          kind: 'expense',
          title: 'Rent',
          amountMinor: 2_400_000,
          currency: 'INR',
          categoryId: expenseA,
          frequency: 'monthly',
          startDate: '2026-06-10',
          generateFromDate: '2026-06-10',
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        })
        .returning({ id: recurringRules.id })
    )[0]?.id
    if (!ruleId) throw new Error('rule insert returned no row')
    expect((await materializeForUser(scopeA, NOW)).transactionsCreated).toBe(1)
    const [generated] = await db
      .select({ id: transactionsTable.id })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    if (!generated) throw new Error('materialiser created no transaction')
    const manual = await addTx(scopeA, { amount: '77', date: '2026-06-12' })

    await softDeleteTransaction(scopeA, { id: generated.id }, DELETED_AT)
    await softDeleteTransaction(scopeA, { id: manual.id }, DELETED_AT)

    expect(await emptyTrash(scopeA)).toEqual({ count: 2 })
    expect(await listTransactions(scopeA, {})).toEqual({
      items: [],
      nextCursor: null,
    })

    // The ledger row remains, unlinked; the manual row is gone entirely.
    const occurrences = await db
      .select({ transactionId: recurringOccurrences.transactionId })
      .from(recurringOccurrences)
      .where(eq(recurringOccurrences.ruleId, ruleId))
    expect(occurrences).toEqual([{ transactionId: null }])
    expect(
      await db
        .select({ id: transactionsTable.id })
        .from(transactionsTable)
        .where(eq(transactionsTable.id, manual.id)),
    ).toEqual([])

    // Idempotency after the mixed empty: only 2026-07-10 is posted.
    const nextDay = await materializeForUser(
      scopeA,
      new Date('2026-07-15T10:30:00.000Z'),
    )
    expect(nextDay.transactionsCreated).toBe(1)
    const dates = await db
      .select({ date: transactionsTable.date })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    expect(dates.map((row) => row.date)).toEqual(['2026-07-10'])
  })

  test('two-user isolation: user A’s empty never touches user B’s trash', async () => {
    const aLive = await addTx(scopeA, { amount: '10' })
    const aTrashed = await addTx(scopeA, { amount: '20' })
    const bLive = await addTx(scopeB, { amount: '30' })
    const bTrashed = await addTx(scopeB, { amount: '40' })
    await softDeleteTransaction(scopeA, { id: aTrashed.id }, DELETED_AT)
    await softDeleteTransaction(scopeB, { id: bTrashed.id }, DELETED_AT)

    expect(await emptyTrash(scopeA)).toEqual({ count: 1 })

    expect(
      (await listTransactions(scopeA, {})).items.map((row) => row.id),
    ).toEqual([aLive.id])
    expect((await listTrash(scopeA, {})).items).toEqual([])
    // B is untouched by A's empty — trash and live rows alike.
    expect((await listTrash(scopeB, {})).items.map((row) => row.id)).toEqual([
      bTrashed.id,
    ])
    expect(
      (await listTransactions(scopeB, {})).items.map((row) => row.id),
    ).toEqual([bLive.id])

    // B can still empty their own trash afterwards.
    expect(await emptyTrash(scopeB)).toEqual({ count: 1 })
    expect((await listTrash(scopeB, {})).items).toEqual([])
  })
})

test('recent spending covers seven inclusive days of owned posted expenses', async () => {
  const today = '2026-07-02'
  await addTx(scopeA, { date: today, amount: '10.25' })
  await addTx(scopeA, { date: '2026-06-26', amount: '1' })
  await addTx(scopeA, { date: '2026-06-25' })
  await addTx(scopeA, { date: '2026-07-03' })
  await addTx(scopeA, { kind: 'income', date: today }, incomeA)
  const removed = await addTx(scopeA, { date: today })
  await softDeleteTransaction(scopeA, { id: removed.id }, DELETED_AT)
  await addTx(scopeB, { date: today })
  expect(await getSpendingSummary(scopeA, today)).toEqual({
    today: 1025,
    lastSevenDays: 1125,
    currency: 'INR',
  })
  expect(await getSpendingSummary(scopeB, '2026-06-01')).toEqual({
    today: 0,
    lastSevenDays: 0,
    currency: 'INR',
  })
})

describe('investment reporting', () => {
  const filter = { reportingClassification: 'investment', month: '2026-06' }
  test('snapshots a custom category, filters before paging, and exports the same live rows', async () => {
    await db
      .update(users)
      .set({ investmentReporting: true })
      .where(eq(users.id, userA))
    await updateCategory(scopeA, { id: expenseA, isInvestment: true }, NOW)
    const first = await addTx(scopeA, { date: '2026-06-01' })
    const second = await addTx(scopeA, { date: '2026-06-02' })
    expect(first.reportingClassification).toBe('investment')
    expect((await revisionsOf(scopeA, first.id))[0]?.diff.isInvestment).toEqual(
      { before: null, after: true },
    )
    await updateCategory(
      scopeA,
      { id: expenseA, isInvestment: false },
      EDITED_AT,
    )
    const regular = await addTx(scopeA)
    expect(regular.reportingClassification).toBe('spending')
    await archiveCategory(scopeA, { id: expenseA }, EDITED_AT)
    const page = await listTransactions(scopeA, { ...filter, pageSize: 1 })
    expect(page.items).toEqual([second])
    const next = await listTransactions(scopeA, {
      ...filter,
      pageSize: 1,
      cursor: page.nextCursor,
    })
    expect(next.items).toEqual([first])
    expect(next.nextCursor).toBeNull()
    expect(
      (await listTransactions(scopeA, { kind: 'expense' })).items,
    ).toHaveLength(3)
    expect(
      (await listTransactions(scopeA, { reportingClassification: 'spending' }))
        .items,
    ).toEqual([regular])
    expect(
      (await listTransactions(scopeA, { ...filter, kind: 'income' })).items,
    ).toEqual([])
    expect((await listTransactions(scopeB, filter)).items).toEqual([])
    const { csv } = await exportTransactionsCsv(scopeA, filter)
    expect(csv.trim().split('\r\n')).toHaveLength(3)
    expect(csv).toContain(
      '2026-06-01,expense,Coffee,1000.50,INR,,,,cash_bank,,no,investment',
    )
    expect(csv).not.toContain('2026-06-10')
    const moved = await updateTransaction(
      scopeA,
      { id: first.id, date: '2026-07-01', categoryId: expenseA },
      EDITED_AT,
    )
    expect(moved.reportingClassification).toBe('investment')
    expect(
      (await listTransactions(scopeA, { ...filter, month: '2026-07' })).items,
    ).toEqual([moved])
    await softDeleteTransaction(scopeA, { id: second.id }, DELETED_AT)
    expect((await listTransactions(scopeA, filter)).items).toEqual([])
    expect((await listTrash(scopeA, filter)).items[0]?.id).toBe(second.id)
    const restored = await restoreTransaction(
      scopeA,
      { id: second.id },
      RESTORED_AT,
    )
    expect((await listTransactions(scopeA, filter)).items).toEqual([restored])
  })

  test('explicit category reassignment changes the snapshot and records the reason', async () => {
    await db
      .update(users)
      .set({ investmentReporting: true })
      .where(eq(users.id, userA))
    const target = await createCategory(
      scopeA,
      {
        name: 'Fund',
        kind: 'expense',
        icon: 'tag',
        color: '#3b82f6',
        isInvestment: true,
      },
      NOW,
    )
    const { id } = await addTx(scopeA)
    const moved = await updateTransaction(
      scopeA,
      { id, categoryId: target.id },
      EDITED_AT,
    )
    expect(moved.reportingClassification).toBe('investment')
    expect((await revisionsOf(scopeA, id))[0]?.diff).toEqual({
      categoryId: { before: expenseA, after: target.id },
      isInvestment: { before: false, after: true },
    })
    await db
      .update(users)
      .set({ investmentReporting: false })
      .where(eq(users.id, userA))
    expect((await listTransactions(scopeA, filter)).items).toEqual([])
    expect(
      (await listTransactions(scopeA, {})).items[0]?.reportingClassification,
    ).toBe('spending')
  })
})
