/**
 * MCP service against a real PostgreSQL (docs/MCP_IMPLEMENTATION_PLAN.md
 * steps 2–3): the exactly-once write path (claim → resolve → write → store,
 * all in ONE transaction), the two read tools, the grant-revocation check
 * and the per-user tools/call rate limit — plus two-user isolation of
 * request ids, categories, entries and grants (ADR-0004).
 *
 * Route-level scope/revocation/rate-limit HTTP behaviour lives in
 * mcp.http.test.ts (over the real server); this file proves the service and
 * gate logic with an injected clock.
 *
 * Connection-substitution seam (ADR-0013 amendment): the hoisted vi.mock
 * stays the FIRST statement so repositories bind to this process's schema.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { and, eq, sql } from 'drizzle-orm'
import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import {
  entityRevisions,
  mcpRateLimits,
  mcpRequests,
  oauthAccessTokens,
  oauthClientResources,
  oauthClients,
  oauthConsents,
  oauthRefreshTokens,
  oauthResources,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import {
  archiveCategory,
  createCategory,
  updateCategory,
} from '../../src/features/categories/server/service'
import {
  consumeToolCall,
  insufficientScopeChallenge,
  isGrantActive,
  MCP_TOOL_CALLS_PER_HOUR,
} from '../../src/features/mcp/server/gate'
import {
  disconnectMcpClient,
  getMcpPaymentAccounts,
  updateMcpTransactionPayment,
  updateMcpTransactionPaymentsBulk,
  previewMcpPaymentRepair,
  applyMcpPaymentRepair,
  getMcpDashboardSummary,
  getMcpTransactions,
  mcpLinkedClientIds,
  saveMcpTransaction,
  saveMcpTransactionsBulk,
} from '../../src/features/mcp/server/service'
import { mcpResource } from '../../src/server/auth'
import { createGoal } from '../../src/features/goals/server/service'
import { setBudget } from '../../src/features/budgets/server/service'
import { createPaymentCard } from '../../src/features/payment-cards/server/service'
import { createTransaction } from '../../src/features/transactions/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-06-15T10:30:00.000Z') // a Monday, 16:00 in Kolkata
const LATER = new Date('2026-06-17T10:30:00.000Z') // two midnights later

const CLIENT_ID = 'mcp-service-test-client'

async function insertUser(email: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      name: 'User',
      email,
      emailVerified: true,
    })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

/** Seeds one consent row for (user, CLIENT_ID) — the active grant. */
async function seedGrant(userId: string): Promise<void> {
  await db
    .insert(oauthClients)
    .values({
      id: crypto.randomUUID(),
      clientId: CLIENT_ID,
      redirectUris: ['http://127.0.0.1/loopback-callback'],
    })
    .onConflictDoNothing({ target: oauthClients.clientId })
  await db.insert(oauthConsents).values({
    id: crypto.randomUUID(),
    clientId: CLIENT_ID,
    userId,
    scopes: ['transactions:create', 'transactions:read'],
  })
}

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
let coffeeA: string
let salaryA: string
let coffeeB: string

/** A valid add_transaction call for user A. */
function validCall(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: 'expense',
    amount: '450.50',
    category: 'Coffee',
    date: 'today',
    requestId: crypto.randomUUID(),
    ...overrides,
  }
}

/** Counts of the write path's rows, for the exactly-once assertions. */
async function countsOf(scope: Scope) {
  const [claims, entries, revisions] = await Promise.all([
    db
      .select({ id: mcpRequests.id })
      .from(mcpRequests)
      .where(eq(mcpRequests.userId, scope.userId)),
    db
      .select({ id: transactionsTable.id })
      .from(transactionsTable)
      .where(eq(transactionsTable.userId, scope.userId)),
    db
      .select({ id: entityRevisions.id })
      .from(entityRevisions)
      .where(eq(entityRevisions.userId, scope.userId)),
  ])
  return {
    claims: claims.length,
    entries: entries.length,
    revisions: revisions.length,
  }
}

beforeAll(async () => {
  await setupTestDb()
  const result = await db.execute<{ db: string }>(
    sql`SELECT current_database() AS db`,
  )
  expect(result.rows[0]?.db).toBe('expense_tracker_test')
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('mcp-a@example.test')
  userB = await insertUser('mcp-b@example.test')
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
  coffeeA = await category(scopeA, 'Coffee', 'expense')
  salaryA = await category(scopeA, 'Salary', 'income')
  // User B owns their OWN Coffee — names collide across users, rows never.
  coffeeB = await category(scopeB, 'Coffee', 'expense')
})

describe('saveMcpTransaction — the exactly-once matrix', () => {
  test('a fresh call saves one entry + one create revision and returns the receipt', async () => {
    const receipt = await saveMcpTransaction(scopeA, validCall(), NOW)
    expect(receipt.duplicated).toBe(false)
    expect(receipt.kind).toBe('expense')
    expect(receipt.amountMinor).toBe(45050)
    expect(receipt.amountDisplay).toBe('₹450.50')
    expect(receipt.currency).toBe('INR')
    expect(receipt.category).toBe('Coffee')
    expect(receipt.categoryId).toBe(coffeeA)
    expect(receipt.date).toBe('2026-06-15')
    // The user's default date format (DD_MMM_YYYY).
    expect(receipt.dateDisplay).toBe('15 Jun 2026')
    expect(await countsOf(scopeA)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
  })

  test('replays an older receipt without a classification after opt-in', async () => {
    const call = validCall()
    const first = await saveMcpTransaction(scopeA, call, NOW)
    await db
      .update(mcpRequests)
      .set({ result: sql`${mcpRequests.result} - 'reportingClassification'` })
      .where(eq(mcpRequests.userId, userA))
    await db
      .update(users)
      .set({ investmentReporting: true })
      .where(eq(users.id, userA))
    expect(await saveMcpTransaction(scopeA, call, LATER)).toEqual({
      ...first,
      reportingClassification: 'spending',
      duplicated: true,
    })
    expect((await countsOf(scopeA)).entries).toBe(1)
  })

  test('a retry with the same requestId returns the ORIGINAL receipt and writes nothing new', async () => {
    const call = validCall()
    const first = await saveMcpTransaction(scopeA, call, NOW)
    const retry = await saveMcpTransaction(scopeA, call, LATER)
    expect(retry).toEqual({ ...first, duplicated: true })
    expect(await countsOf(scopeA)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
  })

  test('a cross-midnight retry resolves the replay BEFORE dates — the original day stands', async () => {
    const call = validCall({ date: 'today' })
    const first = await saveMcpTransaction(scopeA, call, NOW)
    expect(first.date).toBe('2026-06-15')
    // Two midnights later 'today' would resolve to 2026-06-17 — the replay
    // must return the ORIGINAL receipt unchanged instead.
    const retry = await saveMcpTransaction(scopeA, call, LATER)
    expect(retry.date).toBe('2026-06-15')
    expect(retry.dateDisplay).toBe('15 Jun 2026')
    expect(retry.duplicated).toBe(true)
    expect(await countsOf(scopeA)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
  })

  test('the same requestId with different arguments is a CONFLICT and saves nothing', async () => {
    const call = validCall()
    await saveMcpTransaction(scopeA, call, NOW)
    const error = await appErrorOf(
      saveMcpTransaction(scopeA, { ...call, amount: '999.00' }, NOW),
    )
    expect(error.code).toBe('CONFLICT')
    expect(error.message).toContain('already used with different arguments')
    expect(await countsOf(scopeA)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
  })

  test('concurrent retries of one requestId produce ONE entry and identical receipts', async () => {
    const call = validCall()
    const receipts = await Promise.all(
      Array.from({ length: 3 }, () => saveMcpTransaction(scopeA, call, NOW)),
    )
    const fresh = receipts.filter((receipt) => !receipt.duplicated)
    expect(fresh).toHaveLength(1)
    const winner = fresh[0] as (typeof receipts)[number]
    for (const receipt of receipts) {
      expect(receipt).toEqual(
        receipt === winner ? receipt : { ...winner, duplicated: true },
      )
    }
    expect(await countsOf(scopeA)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
  })

  test('a failure AFTER the claim rolls the claim back — a corrected retry succeeds', async () => {
    const call = validCall({ category: 'Ghost' })
    const error = await appErrorOf(saveMcpTransaction(scopeA, call, NOW))
    expect(error.code).toBe('VALIDATION')
    expect(error.message).toContain('No active expense category')
    // The claim rolled back with the write: the key is free again.
    expect(await countsOf(scopeA)).toEqual({
      claims: 0,
      entries: 0,
      revisions: 0,
    })
    // The user creates the category; the SAME requestId now succeeds.
    await createCategory(
      scopeA,
      { name: 'Ghost', kind: 'expense', color: '#ef4444', icon: 'gift' },
      NOW,
    )
    const receipt = await saveMcpTransaction(scopeA, call, NOW)
    expect(receipt.duplicated).toBe(false)
    expect(await countsOf(scopeA)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
  })

  test("relative dates resolve in the user's stored timezone", async () => {
    // Move user A west: 2026-06-15T10:30Z is still Jun 15 in New York but
    // the stored zone must drive the resolution, not the server's.
    await db
      .update(users)
      .set({ timeZone: 'America/New_York' })
      .where(eq(users.id, userA))
    const receipt = await saveMcpTransaction(
      scopeA,
      validCall({ date: 'yesterday' }),
      new Date('2026-06-15T04:30:00.000Z'), // 00:30 New York, 10:00 Kolkata
    )
    expect(receipt.date).toBe('2026-06-14')
  })

  test("the receipt renders in the user's stored date format", async () => {
    await db
      .update(users)
      .set({ dateFormat: 'YYYY-MM-DD' })
      .where(eq(users.id, userA))
    const receipt = await saveMcpTransaction(scopeA, validCall(), NOW)
    expect(receipt.dateDisplay).toBe('2026-06-15')
  })

  test('two users share request ids safely — entries, claims and grants stay isolated', async () => {
    const requestId = crypto.randomUUID()
    const receiptA = await saveMcpTransaction(
      scopeA,
      validCall({ requestId }),
      NOW,
    )
    // Same requestId, same arguments — but user B's OWN category and scope.
    const receiptB = await saveMcpTransaction(
      scopeB,
      validCall({ requestId }),
      NOW,
    )
    // Both saved — the key is per user, never global.
    expect(receiptA.duplicated).toBe(false)
    expect(receiptB.duplicated).toBe(false)
    expect(receiptA.savedId).not.toBe(receiptB.savedId)
    expect(receiptB.categoryId).toBe(coffeeB)
    expect(await countsOf(scopeA)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
    expect(await countsOf(scopeB)).toEqual({
      claims: 1,
      entries: 1,
      revisions: 1,
    })
    // A retried key cannot see B's claim: B's replay is B's own receipt.
    const retryA = await saveMcpTransaction(
      scopeA,
      validCall({ requestId }),
      NOW,
    )
    expect(retryA.savedId).toBe(receiptA.savedId)
    expect(retryA.duplicated).toBe(true)
  })
})

describe('saveMcpTransactionsBulk', () => {
  test('returns ordered receipts and shares retry keys with the single tool', async () => {
    const expense = validCall()
    const income = validCall({
      kind: 'income',
      category: 'Salary',
      amount: '1500',
    })
    const original = await saveMcpTransaction(scopeA, expense, NOW)
    const batch = { transactions: [expense, income] }

    const receipts = await saveMcpTransactionsBulk(scopeA, batch, NOW)
    expect(receipts).toEqual([
      { ...original, duplicated: true },
      expect.objectContaining({
        categoryId: salaryA,
        amountMinor: 150000,
        duplicated: false,
      }),
    ])
    await expect(
      saveMcpTransactionsBulk(scopeA, batch, LATER),
    ).resolves.toEqual(
      receipts.map((receipt) => ({ ...receipt, duplicated: true })),
    )
    await expect(countsOf(scopeA)).resolves.toEqual({
      claims: 2,
      entries: 2,
      revisions: 2,
    })
    const [otherUserReceipt] = await saveMcpTransactionsBulk(
      scopeB,
      { transactions: [expense] },
      NOW,
    )
    expect(otherUserReceipt).toMatchObject({
      categoryId: coffeeB,
      duplicated: false,
    })
    expect(otherUserReceipt?.savedId).not.toBe(original.savedId)
  })

  test('rolls back earlier writes and claims when a later category belongs to another user', async () => {
    const first = validCall()
    const second = validCall({ kind: 'income', category: 'Salary' })
    await expect(
      saveMcpTransactionsBulk(scopeB, { transactions: [first, second] }, NOW),
    ).rejects.toThrow('Transaction 2: No active income category')
    await expect(countsOf(scopeB)).resolves.toEqual({
      claims: 0,
      entries: 0,
      revisions: 0,
    })
    await expect(saveMcpTransaction(scopeB, first, NOW)).resolves.toMatchObject(
      { duplicated: false },
    )
  })
})

describe('getMcpTransactions — the read tool', () => {
  /** Seeds three expenses and one income for user A on DISTINCT days — the
   * list orders by (date desc, id desc) and ids are random UUIDs, so
   * same-day rows would make every order assertion a coin flip. */
  beforeEach(async () => {
    const add = (overrides: Record<string, unknown>) =>
      createTransaction(scopeA, { categoryId: coffeeA, ...overrides }, NOW)
    await add({ kind: 'expense', amount: '1,000.50', date: '2026-06-10' })
    await add({ kind: 'expense', amount: '250.00', date: '2026-06-12' })
    await add({
      kind: 'expense',
      amount: '75.25',
      date: '2026-06-14',
      notes: 'market run',
    })
    await add({
      kind: 'income',
      amount: '50,000.00',
      date: '2026-06-15',
      categoryId: salaryA,
    })
  })

  test('lists newest first, receipt-style, with displays in the user format', async () => {
    const page = await getMcpTransactions(scopeA, {})
    expect(page.items).toHaveLength(4)
    expect(page.nextCursor).toBeNull()
    const [first, second] = page.items
    expect(first?.date).toBe('2026-06-15')
    expect(first?.kind).toBe('income')
    expect(first?.amountDisplay).toBe('₹50,000.00')
    expect(first?.dateDisplay).toBe('15 Jun 2026')
    expect(first?.category).toBe('Salary')
    expect(second?.date).toBe('2026-06-14')
    expect(second?.notes).toBe('market run')
  })

  test('kind, date range and amount bounds filter like the Transactions page', async () => {
    const expenses = await getMcpTransactions(scopeA, { kind: 'expense' })
    expect(expenses.items).toHaveLength(3)
    const windowed = await getMcpTransactions(scopeA, {
      from: '2026-06-11',
      to: '2026-06-13',
    })
    expect(windowed.items.map((entry) => entry.date)).toEqual(['2026-06-12'])
    const expensive = await getMcpTransactions(scopeA, {
      amountMin: '300.00',
      amountMax: '2000.00',
    })
    expect(expensive.items.map((entry) => entry.amountMinor)).toEqual([100050])
  })

  test('q searches notes case-insensitively', async () => {
    const page = await getMcpTransactions(scopeA, { q: 'MARKET' })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.notes).toBe('market run')
  })

  test('category names resolve case-insensitively against ACTIVE categories', async () => {
    const page = await getMcpTransactions(scopeA, {
      category: ' coffee ',
      kind: 'expense',
    })
    expect(page.items).toHaveLength(3)
    expect(page.items.every((entry) => entry.category === 'Coffee')).toBe(true)
  })

  test('an archived category name no longer matches', async () => {
    await archiveCategory(scopeA, { id: coffeeA }, NOW)
    const error = await appErrorOf(
      getMcpTransactions(scopeA, { category: 'Coffee' }),
    )
    expect(error.code).toBe('VALIDATION')
    expect(error.message).toContain('No active category')
  })

  test('a wrong-kind name asks for disambiguation when kind is given, matches when absent', async () => {
    // With kind ABSENT the unique active name WINS (Salary is the only
    // active category with that name) — the filter resolves and matches.
    const page = await getMcpTransactions(scopeA, { category: 'salary' })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.category).toBe('Salary')
    // With kind=expense the same name has NO active expense match — ask.
    const asExpense = await appErrorOf(
      getMcpTransactions(scopeA, { category: 'Salary', kind: 'expense' }),
    )
    expect(asExpense.code).toBe('VALIDATION')
    expect(asExpense.message).toContain('No active expense category')
  })

  test('an ambiguous name (same name in both kinds) asks, even with kind absent', async () => {
    await createCategory(
      scopeA,
      { name: 'Coffee', kind: 'income', color: '#f97316', icon: 'tag' },
      NOW,
    )
    const ambiguous = await appErrorOf(
      getMcpTransactions(scopeA, { category: 'Coffee' }),
    )
    expect(ambiguous.code).toBe('VALIDATION')
    expect(ambiguous.message).toContain('matches 2 active categories')
    // Naming the kind disambiguates.
    const income = await getMcpTransactions(scopeA, {
      category: 'Coffee',
      kind: 'income',
    })
    expect(income.items).toHaveLength(0)
  })

  test('a foreign category name never matches (two-user isolation)', async () => {
    await createCategory(
      scopeB,
      { name: 'Secret', kind: 'expense', color: '#eab308', icon: 'tag' },
      NOW,
    )
    const error = await appErrorOf(
      getMcpTransactions(scopeA, { category: 'Secret' }),
    )
    expect(error.code).toBe('VALIDATION')
  })

  test('cursor paging: limit 2 over 4 rows, then the rest, then null', async () => {
    const pageOne = await getMcpTransactions(scopeA, { limit: 2 })
    expect(pageOne.items).toHaveLength(2)
    expect(typeof pageOne.nextCursor).toBe('string')
    const pageTwo = await getMcpTransactions(scopeA, {
      limit: 2,
      cursor: pageOne.nextCursor as string,
    })
    expect(pageTwo.items).toHaveLength(2)
    expect(pageTwo.nextCursor).toBeNull()
    // The pages partition the rows without overlap.
    const ids = [...pageOne.items, ...pageTwo.items].map((entry) => entry.id)
    expect(new Set(ids).size).toBe(4)
  })
})

describe('MCP payment corrections', () => {
  const cardInput = {
    name: 'Everyday',
    openingDate: '2026-06-01',
    openingAmount: '0',
    lastFour: '0012',
  }
  function purchase() {
    return createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '350',
        categoryId: coffeeA,
        date: '2026-06-13',
      },
      NOW,
    )
  }

  test('lists owned accounts and discloses assignments only to card-scoped readers', async () => {
    const card = await createPaymentCard(scopeA, cardInput, NOW)
    const foreign = await createPaymentCard(
      scopeB,
      { ...cardInput, name: 'Foreign card' },
      NOW,
    )
    const accounts = await getMcpPaymentAccounts(scopeA, {}, NOW)
    expect(accounts.cards).toMatchObject([
      { id: card.id, lastFour: '0012', outstandingMinor: 0 },
    ])
    expect(accounts.cards.some((row) => row.id === foreign.id)).toBe(false)
    const txn = await purchase()
    const input = {
      transactionId: txn.id,
      expectedUpdatedAt: txn.updatedAt,
      requestId: crypto.randomUUID(),
      paymentMethod: 'card',
      cardId: card.id,
      confirmed: true,
    }
    const [first, second] = await Promise.all([
      updateMcpTransactionPayment(scopeA, input, LATER),
      updateMcpTransactionPayment(scopeA, input, LATER),
    ])
    expect([first.duplicated, second.duplicated].filter(Boolean)).toHaveLength(
      1,
    )
    expect(first).toMatchObject({
      id: txn.id,
      cardId: card.id,
      paymentMethod: 'card',
    })
    expect((await getMcpTransactions(scopeA, {})).items[0]).not.toHaveProperty(
      'cardId',
    )
    expect((await getMcpTransactions(scopeA, {}, true)).items[0]).toMatchObject(
      { cardId: card.id, updatedAt: first.updatedAt },
    )
    await expect(
      updateMcpTransactionPayment(scopeA, { ...input, isRefund: true }, LATER),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      updateMcpTransactionPayment(
        scopeA,
        { ...input, requestId: crypto.randomUUID() },
        LATER,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      updateMcpTransactionPayment(
        scopeB,
        { ...input, requestId: crypto.randomUUID() },
        LATER,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      updateMcpTransactionPayment(
        scopeA,
        {
          ...input,
          expectedUpdatedAt: first.updatedAt,
          cardId: foreign.id,
          requestId: crypto.randomUUID(),
        },
        LATER,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(
      (await getMcpPaymentAccounts(scopeA, {}, LATER)).cards[0]
        ?.outstandingMinor,
    ).toBe(35_000)
  })

  test('rolls back a payment batch if a later row is stale and replays an accepted batch', async () => {
    const card = await createPaymentCard(scopeA, cardInput, NOW)
    const [one, two] = [await purchase(), await purchase()]
    const updates = [one, two].map((txn) => ({
      transactionId: txn.id,
      expectedUpdatedAt: txn.updatedAt,
      paymentMethod: 'card',
      cardId: card.id,
    }))
    const request = { confirmed: true, requestId: crypto.randomUUID(), updates }
    await expect(
      updateMcpTransactionPaymentsBulk(
        scopeA,
        {
          ...request,
          updates: [
            updates[0],
            { ...updates[1], expectedUpdatedAt: LATER.toISOString() },
          ],
        },
        LATER,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(
      (await getMcpTransactions(scopeA, { paymentMethod: 'card' })).items,
    ).toEqual([])
    expect(
      await updateMcpTransactionPaymentsBulk(scopeA, request, LATER),
    ).toMatchObject({
      duplicated: false,
      updates: [{ id: one.id }, { id: two.id }],
    })
    expect(
      await updateMcpTransactionPaymentsBulk(scopeA, request, LATER),
    ).toMatchObject({ duplicated: true })
  })

  test('requires a reviewed conversion and can undo it without adding another entry', async () => {
    const card = await createPaymentCard(scopeA, cardInput, NOW)
    const txn = await purchase()
    await db
      .update(transactionsTable)
      .set({ paymentMethod: null })
      .where(eq(transactionsTable.id, txn.id))
    const item = {
      transactionId: txn.id,
      cardId: card.id,
      expectedUpdatedAt: txn.updatedAt,
      expectedCardRevision: card.revision,
      revisionId: crypto.randomUUID(),
    }
    const conversion = { ...item, action: 'apply' }
    const preview = await previewMcpPaymentRepair(scopeA, conversion)
    const request = {
      ...conversion,
      confirmed: true,
      requestId: crypto.randomUUID(),
      reviewDigest: preview.reviewDigest,
    }
    await expect(
      applyMcpPaymentRepair(
        scopeA,
        { ...request, reviewDigest: '0'.repeat(64) },
        LATER,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await applyMcpPaymentRepair(scopeA, request, LATER)).toMatchObject({
      transactionId: txn.id,
      revisionId: item.revisionId,
      action: 'apply',
      duplicated: false,
    })
    expect(await applyMcpPaymentRepair(scopeA, request, LATER)).toMatchObject({
      duplicated: true,
    })
    expect(
      (await getMcpTransactions(scopeA, { kind: 'transfer' }, true)).items,
    ).toMatchObject([{ id: txn.id, amountMinor: 35_000, cardId: card.id }])
    const undo = { ...item, action: 'undo' }
    const undoPreview = await previewMcpPaymentRepair(scopeA, undo)
    expect(
      await applyMcpPaymentRepair(
        scopeA,
        {
          ...undo,
          confirmed: true,
          requestId: crypto.randomUUID(),
          reviewDigest: undoPreview.reviewDigest,
        },
        LATER,
      ),
    ).toMatchObject({ action: 'undo', duplicated: false })
    expect((await getMcpTransactions(scopeA, {}, true)).items).toMatchObject([
      { id: txn.id, kind: 'expense', paymentMethod: null, cardId: null },
    ])
  })
})

describe('getMcpDashboardSummary — the read tool', () => {
  test('keeps a card purchase, repayment and refund distinct in existing read tools', async () => {
    const card = await createPaymentCard(
      scopeA,
      {
        name: 'Distinctive issuer label',
        openingDate: '2026-06-01',
        openingAmount: '12000',
      },
      NOW,
    )
    const purchase = {
      kind: 'expense',
      paymentMethod: 'card',
      cardId: card.id,
      categoryId: coffeeA,
      date: '2026-06-12',
    }
    await createTransaction(scopeA, { ...purchase, amount: '3000' }, NOW)
    await createTransaction(
      scopeA,
      { ...purchase, amount: '250', isRefund: true },
      NOW,
    )
    await createTransaction(
      scopeA,
      {
        kind: 'transfer',
        paymentMethod: 'cash_bank',
        cardId: card.id,
        amount: '10000',
        date: '2026-06-13',
      },
      NOW,
    )

    const summary = await getMcpDashboardSummary(scopeA, {}, NOW)
    expect(summary.expenses[0]?.amountMinor).toBe(275_000)
    expect(summary.cashFlow).toMatchObject([
      { currency: 'INR', amountMinor: -1_000_000, unknownExpenseCount: 0 },
    ])
    const repayments = await getMcpTransactions(scopeA, { kind: 'transfer' })
    expect(repayments.items).toMatchObject([
      { kind: 'transfer', paymentMethod: 'cash_bank', category: null },
    ])
    expect(repayments.items[0]).not.toHaveProperty('cardId')
    expect(repayments.items[0]).not.toHaveProperty('cardName')
    expect(
      (await getMcpTransactions(scopeA, { q: 'Distinctive issuer label' }))
        .items,
    ).toEqual([])
    const purchases = await getMcpTransactions(scopeA, {
      paymentMethod: 'card',
    })
    expect(purchases.items).toHaveLength(2)
    expect(purchases.items.some(({ isRefund }) => isRefund)).toBe(true)
  })

  test('records each SIP once, pages contributions and reconciles the prior month by currency', async () => {
    await db
      .update(users)
      .set({ investmentReporting: true })
      .where(eq(users.id, userA))
    await createCategory(
      scopeA,
      {
        name: 'Index fund',
        kind: 'expense',
        color: '#3b82f6',
        icon: 'tag',
        isInvestment: true,
      },
      NOW,
    )
    const sip = validCall({
      category: 'Index fund',
      amount: '5000',
      date: '2026-05-31',
    })
    const receipt = await saveMcpTransaction(scopeA, sip, NOW)
    expect(receipt.reportingClassification).toBe('investment')
    expect(await saveMcpTransaction(scopeA, sip, LATER)).toEqual({
      ...receipt,
      duplicated: true,
    })
    const batch = {
      transactions: [
        validCall({
          category: 'Index fund',
          amount: '25000',
          date: '2026-05-01',
        }),
        validCall({ amount: '40000', date: '2026-05-10' }),
        validCall({
          kind: 'income',
          category: 'Salary',
          amount: '100000',
          date: '2026-05-11',
        }),
      ],
    }
    const receipts = await saveMcpTransactionsBulk(scopeA, batch, NOW)
    expect(receipts.map((r) => r.reportingClassification)).toEqual([
      'investment',
      'spending',
      'income',
    ])
    expect(await saveMcpTransactionsBulk(scopeA, batch, LATER)).toEqual(
      receipts.map((r) => ({ ...r, duplicated: true })),
    )
    const filter = { kind: 'expense', from: '2026-05-01', to: '2026-05-31' }
    expect((await getMcpTransactions(scopeA, filter)).items).toHaveLength(3)
    expect(
      (
        await getMcpTransactions(scopeA, {
          ...filter,
          reportingClassification: 'spending',
        })
      ).items,
    ).toMatchObject([
      { category: 'Coffee', reportingClassification: 'spending' },
    ])
    const investments = {
      ...filter,
      reportingClassification: 'investment',
      limit: 1,
    }
    const first = await getMcpTransactions(scopeA, investments)
    expect(first.items).toMatchObject([
      {
        id: receipt.savedId,
        kind: 'expense',
        reportingClassification: 'investment',
      },
    ])
    expect(first.nextCursor).toBeTruthy()
    const last = await getMcpTransactions(scopeA, {
      ...investments,
      cursor: first.nextCursor,
    })
    expect(last.items).toMatchObject([{ amountMinor: 2_500_000 }])
    expect(last.nextCursor).toBeNull()
    expect((await getMcpTransactions(scopeB, investments)).items).toEqual([])
    expect(
      await getMcpDashboardSummary(scopeA, { month: '2026-05' }, NOW),
    ).toMatchObject({
      month: '2026-05',
      investmentReporting: true,
      investments: [{ currency: 'INR', amountMinor: 3_000_000 }],
      expenses: [{ currency: 'INR', amountMinor: 4_000_000 }],
      net: [{ currency: 'INR', amountMinor: 6_000_000 }],
      savingsRate: [{ currency: 'INR', rate: 0.6 }],
      cashFlow: [{ currency: 'INR', amountMinor: 3_000_000, complete: true }],
    })
  })

  test('assembles the dashboard aggregates for the requested month', async () => {
    await createTransaction(
      scopeA,
      {
        kind: 'income',
        amount: '60,000.00',
        date: '2026-06-01',
        categoryId: salaryA,
      },
      NOW,
    )
    await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '1,200.00',
        date: NOW.toISOString().slice(0, 10),
        categoryId: coffeeA,
      },
      NOW,
    )
    await setBudget(
      scopeA,
      { categoryId: coffeeA, amount: '2,000.00', month: '2026-06' },
      NOW,
    )
    await createGoal(
      scopeA,
      { name: 'Emergency fund', target: '1,00,000.00' },
      NOW,
    )
    await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '300.00',
        date: NOW.toISOString().slice(0, 10),
        categoryId: coffeeA,
      },
      NOW,
    )

    const summary = await getMcpDashboardSummary(scopeA, {}, NOW)
    expect(summary.month).toBe('2026-06')
    expect(summary.today).toBe('2026-06-15')
    expect(summary.timeZone).toBe('Asia/Kolkata')
    // Spending summary (last-7-days window covers the June expenses).
    expect(summary.spending.lastSevenDays.amountMinor).toBe(150000)
    expect(summary.spending.lastSevenDays.amountDisplay).toBe('₹1,500.00')
    // Month KPIs per currency, with net = income − expenses (integer paise).
    expect(summary.income).toEqual([
      { currency: 'INR', amountMinor: 6000000, amountDisplay: '₹60,000.00' },
    ])
    expect(summary.expenses[0]?.amountMinor).toBe(150000)
    expect(summary.net[0]?.amountMinor).toBe(6000000 - 150000)
    expect(summary.cashFlow).toMatchObject([
      { currency: 'INR', amountMinor: 5_850_000, unknownExpenseCount: 0 },
    ])

    // Budget statuses reuse the budgets feature's typed seam, and each row
    // carries the server-composed reason (FIN-02) — plus the BUD-01 period
    // fields, whose monthly constants leave `text` exactly the reason.
    expect(summary.budgets).toHaveLength(1)
    expect(summary.budgets[0]).toMatchObject({
      category: 'Coffee',
      spentDisplay: '₹1,500.00',
      remainingDisplay: '₹500.00',
      status: 'ok',
      reason: '₹500.00 left of ₹2,000.00.',
      categoryIsFixed: false,
      periodKind: 'monthly',
      baseMinor: 200_000,
      baseDisplay: '₹2,000.00',
      carryInMinor: 0,
      carryInDisplay: '₹0.00',
      carryOutMinor: null,
      carryOutDisplay: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
      monthlyFundingDisplay: null,
      text: '₹500.00 left of ₹2,000.00.',
    })
    // Coverage: all of this month's spending sits under a budget.
    expect(summary.budgetCoverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: 150_000,
        unbudgetedMinor: 0,
        coveredPercent: 1,
      },
    ])
    // Goal progress with displays.
    expect(summary.goals[0]?.name).toBe('Emergency fund')
    expect(summary.goals[0]?.targetDisplay).toBe('₹1,00,000.00')
    expect(summary.goals[0]?.progressPercent).toBe(0)
    // The health score is present and bounded.
    expect(summary.healthScore.total).toBeGreaterThanOrEqual(0)
    expect(summary.healthScore.total).toBeLessThanOrEqual(100)
    expect(summary.healthScore.components).toHaveLength(5)
  })

  test('a budget paid exactly to its limit is at_limit with its reason, never over (FIN-02)', async () => {
    const pocket = await createCategory(
      scopeA,
      { name: 'Pocket Money', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
    await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '1,000.00',
        date: NOW.toISOString().slice(0, 10),
        categoryId: pocket.id,
      },
      NOW,
    )
    await setBudget(
      scopeA,
      { categoryId: pocket.id, amount: '1,000.00', month: '2026-06' },
      NOW,
    )
    const row = (await getMcpDashboardSummary(scopeA, {}, NOW)).budgets.find(
      (budget) => budget.category === 'Pocket Money',
    )
    expect(row).toMatchObject({
      status: 'at_limit',
      spentDisplay: '₹1,000.00',
      remainingMinor: 0,
      remainingDisplay: '₹0.00',
      reason: 'Fully used — ₹1,000.00 of ₹1,000.00. Anything more is over.',
      categoryIsFixed: false,
    })

    // The same spend on a fixed commitment reads as paid in full.
    await updateCategory(scopeA, { id: pocket.id, isFixed: true }, NOW)
    expect(
      (await getMcpDashboardSummary(scopeA, {}, NOW)).budgets.find(
        (budget) => budget.category === 'Pocket Money',
      ),
    ).toMatchObject({
      status: 'at_limit',
      categoryIsFixed: true,
      reason: 'Paid in full — exactly the ₹1,000.00 planned. Not an overrun.',
    })
  })

  test('budget rows carry the period fields and the period text line (BUD-01)', async () => {
    // A rollover run starting this month with an explicit opening carry:
    // allowance = ₹10,000.00 carried in + ₹5,000.00 base = ₹15,000.00; the
    // month's ₹12,000.00 spend is exactly 80 % of it.
    const travel = await createCategory(
      scopeA,
      { name: 'Travel', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
    await setBudget(
      scopeA,
      {
        categoryId: travel.id,
        amount: '5,000.00',
        month: '2026-06',
        periodKind: 'rollover',
        openingCarry: '10,000.00',
      },
      NOW,
    )
    await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '12,000.00',
        date: NOW.toISOString().slice(0, 10),
        categoryId: travel.id,
      },
      NOW,
    )
    // An annual limit on the calendar year (D6): the March row predates the
    // budget row and still counts — ₹48,000.00 year to date, exactly 80 %.
    const repairs = await createCategory(
      scopeA,
      { name: 'Repairs', kind: 'expense', color: '#3b82f6', icon: 'tag' },
      NOW,
    )
    await setBudget(
      scopeA,
      {
        categoryId: repairs.id,
        amount: '60,000.00',
        month: '2026-06',
        periodKind: 'annual',
      },
      NOW,
    )
    await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '30,000.00',
        date: '2026-03-20',
        categoryId: repairs.id,
      },
      NOW,
    )
    await createTransaction(
      scopeA,
      {
        kind: 'expense',
        amount: '18,000.00',
        date: '2026-06-02',
        categoryId: repairs.id,
      },
      NOW,
    )

    const rows = (await getMcpDashboardSummary(scopeA, {}, NOW)).budgets
    expect(rows.find((row) => row.category === 'Travel')).toMatchObject({
      status: 'warning',
      budgetMinor: 1_500_000,
      budgetDisplay: '₹15,000.00',
      baseMinor: 500_000,
      baseDisplay: '₹5,000.00',
      carryInMinor: 1_000_000,
      carryInDisplay: '₹10,000.00',
      carryOutMinor: 300_000,
      carryOutDisplay: '₹3,000.00',
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
      monthlyFundingDisplay: null,
      reason:
        '₹3,000.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in) — 80 % or more used.',
      text: '₹3,000.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in) — 80 % or more used. ₹3,000.00 carries to next month.',
    })
    expect(rows.find((row) => row.category === 'Repairs')).toMatchObject({
      status: 'warning',
      budgetMinor: 6_000_000,
      budgetDisplay: '₹60,000.00',
      baseMinor: 6_000_000,
      baseDisplay: '₹60,000.00',
      carryInMinor: 0,
      carryInDisplay: '₹0.00',
      carryOutMinor: null,
      carryOutDisplay: null,
      annualMonthsElapsed: 6,
      monthlyFundingMinor: 500_000,
      monthlyFundingDisplay: '₹5,000.00',
      spentMinor: 4_800_000,
      spentDisplay: '₹48,000.00',
      reason:
        '₹12,000.00 left of the ₹60,000.00 annual budget (year to date) — 80 % or more used.',
      text: '₹12,000.00 left of the ₹60,000.00 annual budget (year to date) — 80 % or more used. 6 of 12 months elapsed, about ₹5,000.00 a month.',
    })
  })

  test('an explicit month is honoured; aggregates stay empty-shaped for empty months', async () => {
    const summary = await getMcpDashboardSummary(
      scopeA,
      { month: '2025-01' },
      NOW,
    )
    expect(summary.month).toBe('2025-01')
    expect(summary.income).toEqual([])
    expect(summary.budgets).toEqual([])
    expect(summary.budgetCoverage).toEqual([])
  })

  test('invalid months and unknown fields are rejected', async () => {
    const bad = await appErrorOf(
      getMcpDashboardSummary(scopeA, { month: '2026-13' }, NOW),
    )
    expect(bad.code).toBe('VALIDATION')
    const foreign = await appErrorOf(
      getMcpDashboardSummary(scopeA, { month: '2026-06', userId: 'x' }, NOW),
    )
    expect(foreign.code).toBe('VALIDATION')
  })
})

describe('grant revocation + tools/call rate limit (gate)', () => {
  test('insufficientScopeChallenge builds the exact RFC 6750 step-up envelope', () => {
    const response = insufficientScopeChallenge(
      ['transactions:create'],
      'https://app.example/mcp',
    )
    expect(response).not.toBeNull()
    expect(response?.status).toBe(403)
    expect(response?.headers.get('cache-control')).toBe('no-store')
    const challenge = response?.headers.get('www-authenticate') ?? ''
    expect(challenge).toContain('error="insufficient_scope"')
    expect(challenge).toContain('scope="transactions:create"')
    expect(challenge).toContain(
      'resource_metadata="https://app.example/.well-known/oauth-protected-resource/mcp"',
    )
    // Several missing scopes are all named, space-separated.
    const both = insufficientScopeChallenge(
      ['transactions:read', 'transactions:create'],
      'https://app.example/mcp',
    )
    expect(both?.headers.get('www-authenticate')).toContain(
      'scope="transactions:create transactions:read"',
    )
    // Nothing required → nothing to challenge (never a challenge by default).
    expect(insufficientScopeChallenge([], 'https://app.example/mcp')).toBeNull()
  })

  test('ChatGPT receives a tool-level OAuth challenge without dispatch', async () => {
    const permissions = ['transactions:read', 'cards:read', 'transactions:edit']
    const resource = 'https://app.example/mcp'
    const response = insufficientScopeChallenge(permissions, resource, {
      clientId: 'https://chatgpt.com/client.json',
      id: 42,
    })
    expect(response?.status).toBe(200)
    const challenge = insufficientScopeChallenge(
      permissions,
      resource,
    )?.headers.get('www-authenticate')
    expect(await response?.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 42,
      result: { isError: true, _meta: { 'mcp/www_authenticate': [challenge] } },
    })
    expect(
      insufficientScopeChallenge(permissions, resource, {
        clientId: 'https://chatgpt.com.example/client',
        id: 42,
      })?.status,
    ).toBe(403)
  })

  test('isGrantActive follows the consent row — deleting it disconnects the client', async () => {
    await seedGrant(userA)
    expect(await isGrantActive(scopeA, CLIENT_ID)).toBe(true)
    await db.delete(oauthConsents).where(eq(oauthConsents.userId, userA))
    expect(await isGrantActive(scopeA, CLIENT_ID)).toBe(false)
  })

  test('isGrantActive is false for unknown clients, empty ids and other users', async () => {
    await seedGrant(userA)
    expect(await isGrantActive(scopeA, 'never-registered')).toBe(false)
    expect(await isGrantActive(scopeA, '')).toBe(false)
    expect(await isGrantActive({ userId: '' }, CLIENT_ID)).toBe(false)
    expect(await isGrantActive(scopeB, CLIENT_ID)).toBe(false)
  })

  test('the rate limit admits the configured calls, then refuses with Retry-After', async () => {
    let verdict = { allowed: true, retryAfterSeconds: 0 }
    for (let index = 0; index < MCP_TOOL_CALLS_PER_HOUR; index++) {
      verdict = await consumeToolCall(scopeA, NOW)
      expect(verdict.allowed).toBe(true)
    }
    verdict = await consumeToolCall(scopeA, NOW)
    expect(verdict.allowed).toBe(false)
    expect(verdict.retryAfterSeconds).toBeGreaterThan(0)
    expect(verdict.retryAfterSeconds).toBeLessThanOrEqual(3600)
    // The counter row shows the truth.
    const [row] = await db
      .select()
      .from(mcpRateLimits)
      .where(eq(mcpRateLimits.userId, userA))
    expect(row?.count).toBe(MCP_TOOL_CALLS_PER_HOUR + 1)
  })

  test('the window expires — a later call starts a fresh window', async () => {
    for (let index = 0; index < MCP_TOOL_CALLS_PER_HOUR; index++) {
      await consumeToolCall(scopeA, NOW)
    }
    expect((await consumeToolCall(scopeA, NOW)).allowed).toBe(false)
    // Two hours later the window has closed: count resets to 1.
    const verdict = await consumeToolCall(
      scopeA,
      new Date(NOW.getTime() + 2 * 3600 * 1000),
    )
    expect(verdict.allowed).toBe(true)
    const [row] = await db
      .select()
      .from(mcpRateLimits)
      .where(eq(mcpRateLimits.userId, userA))
    expect(row?.count).toBe(1)
  })

  test("per-user isolation: one user's exhausted budget never touches another", async () => {
    for (let index = 0; index < MCP_TOOL_CALLS_PER_HOUR + 1; index++) {
      await consumeToolCall(scopeA, NOW)
    }
    const verdictB = await consumeToolCall(scopeB, NOW)
    expect(verdictB.allowed).toBe(true)
    const rows = await db.select().from(mcpRateLimits)
    expect(rows).toHaveLength(2)
  })
})

describe('disconnectMcpClient — revoke the grant AND the tokens', () => {
  const OTHER_CLIENT_ID = 'mcp-other-client'

  /** Consents A↔CLIENT_ID, A↔OTHER_CLIENT_ID, B↔CLIENT_ID, with token rows
   * per pair (two of each family for A↔CLIENT_ID, one elsewhere). */
  let consentA_Mcp: string
  let consentA_Other: string
  let consentB_Mcp: string

  beforeEach(async () => {
    await db
      .insert(oauthClients)
      .values([
        {
          id: crypto.randomUUID(),
          clientId: CLIENT_ID,
          redirectUris: ['http://127.0.0.1/loopback-callback'],
        },
        {
          id: crypto.randomUUID(),
          clientId: OTHER_CLIENT_ID,
          redirectUris: ['http://127.0.0.1/loopback-callback'],
        },
      ])
      .onConflictDoNothing({ target: oauthClients.clientId })
    const consents = await db
      .insert(oauthConsents)
      .values([
        {
          id: crypto.randomUUID(),
          clientId: CLIENT_ID,
          userId: userA,
          scopes: ['transactions:create', 'transactions:read'],
        },
        {
          id: crypto.randomUUID(),
          clientId: OTHER_CLIENT_ID,
          userId: userA,
          scopes: ['profile'],
        },
        {
          id: crypto.randomUUID(),
          clientId: CLIENT_ID,
          userId: userB,
          scopes: ['transactions:read'],
        },
      ])
      .returning({
        id: oauthConsents.id,
        userId: oauthConsents.userId,
        clientId: oauthConsents.clientId,
      })
    consentA_Mcp =
      consents.find((row) => row.userId === userA && row.clientId === CLIENT_ID)
        ?.id ?? ''
    consentA_Other =
      consents.find(
        (row) => row.userId === userA && row.clientId === OTHER_CLIENT_ID,
      )?.id ?? ''
    consentB_Mcp = consents.find((row) => row.userId === userB)?.id ?? ''

    const refreshRows: Array<typeof oauthRefreshTokens.$inferInsert> = []
    const accessRows: Array<typeof oauthAccessTokens.$inferInsert> = []
    const pairs = [
      [userA, CLIENT_ID],
      [userA, CLIENT_ID],
      [userA, OTHER_CLIENT_ID],
      [userB, CLIENT_ID],
    ] as const
    for (const [pairIndex, [userId, clientId]] of pairs.entries()) {
      refreshRows.push({
        id: crypto.randomUUID(),
        token: `rt-${pairIndex}-${clientId}-${userId.slice(0, 8)}`,
        clientId,
        userId,
        scopes: ['transactions:read'],
      })
      accessRows.push({
        id: crypto.randomUUID(),
        token: `at-${pairIndex}-${clientId}-${userId.slice(0, 8)}`,
        clientId,
        userId,
        scopes: ['transactions:read'],
      })
    }
    await db.insert(oauthRefreshTokens).values(refreshRows)
    await db.insert(oauthAccessTokens).values(accessRows)
  })

  /** Token rows of ONE (user, client) pair. */
  async function tokenCount(userId: string, clientId: string) {
    const [refresh, access] = await Promise.all([
      db
        .select({ id: oauthRefreshTokens.id })
        .from(oauthRefreshTokens)
        .where(
          and(
            eq(oauthRefreshTokens.userId, userId),
            eq(oauthRefreshTokens.clientId, clientId),
          ),
        ),
      db
        .select({ id: oauthAccessTokens.id })
        .from(oauthAccessTokens)
        .where(
          and(
            eq(oauthAccessTokens.userId, userId),
            eq(oauthAccessTokens.clientId, clientId),
          ),
        ),
    ])
    return { refresh: refresh.length, access: access.length }
  }

  test('one call revokes the consent and BOTH token families of that client only', async () => {
    const result = await disconnectMcpClient(scopeA, {
      consentId: consentA_Mcp,
    })
    expect(result).toEqual({
      clientId: CLIENT_ID,
      revokedRefreshTokens: 2,
      revokedAccessTokens: 2,
    })
    // The consent row is gone.
    const consentRows = await db
      .select({ id: oauthConsents.id })
      .from(oauthConsents)
      .where(eq(oauthConsents.id, consentA_Mcp))
    expect(consentRows).toHaveLength(0)
    // The disconnected client's tokens are gone for user A…
    expect(await tokenCount(userA, CLIENT_ID)).toEqual({
      refresh: 0,
      access: 0,
    })
    // …while the SAME user's other client keeps its rows and consent…
    expect(await tokenCount(userA, OTHER_CLIENT_ID)).toEqual({
      refresh: 1,
      access: 1,
    })
    const otherConsent = await db
      .select({ id: oauthConsents.id })
      .from(oauthConsents)
      .where(eq(oauthConsents.id, consentA_Other))
    expect(otherConsent).toHaveLength(1)
    // …and user B's rows for the SAME client survive (scope, never client-wide).
    expect(await tokenCount(userB, CLIENT_ID)).toEqual({
      refresh: 1,
      access: 1,
    })
    const bConsent = await db
      .select({ id: oauthConsents.id })
      .from(oauthConsents)
      .where(eq(oauthConsents.id, consentB_Mcp))
    expect(bConsent).toHaveLength(1)
  })

  test('a consent belonging to ANOTHER user answers 404 and deletes nothing', async () => {
    const beforeB = await tokenCount(userB, CLIENT_ID)
    const error = await appErrorOf(
      disconnectMcpClient(scopeA, { consentId: consentB_Mcp }),
    )
    expect(error.code).toBe('NOT_FOUND')
    // Nothing moved: B's consent and tokens are untouched.
    const consentRows = await db
      .select({ id: oauthConsents.id })
      .from(oauthConsents)
      .where(eq(oauthConsents.id, consentB_Mcp))
    expect(consentRows).toHaveLength(1)
    expect(await tokenCount(userB, CLIENT_ID)).toEqual(beforeB)
  })

  test('an unknown consentId answers 404', async () => {
    const error = await appErrorOf(
      disconnectMcpClient(scopeA, { consentId: crypto.randomUUID() }),
    )
    expect(error.code).toBe('NOT_FOUND')
  })

  test('a non-uuid consentId is a VALIDATION, not a lookup', async () => {
    const error = await appErrorOf(
      disconnectMcpClient(scopeA, { consentId: 'not-a-uuid' }),
    )
    expect(error.code).toBe('VALIDATION')
  })

  test('the /mcp gate flips for the disconnected client and ONLY that client', async () => {
    expect(await isGrantActive(scopeA, CLIENT_ID)).toBe(true)
    expect(await isGrantActive(scopeA, OTHER_CLIENT_ID)).toBe(true)
    await disconnectMcpClient(scopeA, { consentId: consentA_Mcp })
    // The route's grant check (unchanged code) now refuses this client.
    expect(await isGrantActive(scopeA, CLIENT_ID)).toBe(false)
    // The other client's grant is untouched.
    expect(await isGrantActive(scopeA, OTHER_CLIENT_ID)).toBe(true)
  })
})

describe('mcpLinkedClientIds — the status panel MCP filter', () => {
  test('only clients linked to the MCP resource survive', async () => {
    const UNLINKED_CLIENT_ID = 'mcp-unlinked-client'
    await db
      .insert(oauthClients)
      .values([
        {
          id: crypto.randomUUID(),
          clientId: CLIENT_ID,
          redirectUris: ['http://127.0.0.1/loopback-callback'],
        },
        {
          id: crypto.randomUUID(),
          clientId: UNLINKED_CLIENT_ID,
          redirectUris: ['http://127.0.0.1/loopback-callback'],
        },
      ])
      .onConflictDoNothing({ target: oauthClients.clientId })
    // The MCP resource row (identifier = the app's canonical resource) and
    // the client↔resource link for CLIENT_ID only.
    await db
      .insert(oauthResources)
      .values({
        id: crypto.randomUUID(),
        identifier: mcpResource,
        name: 'Expense Tracker MCP',
      })
      .onConflictDoNothing({ target: oauthResources.identifier })
    await db
      .insert(oauthClientResources)
      .values({
        id: crypto.randomUUID(),
        clientId: CLIENT_ID,
        resourceId: mcpResource,
      })
      .onConflictDoNothing({
        target: [
          oauthClientResources.clientId,
          oauthClientResources.resourceId,
        ],
      })

    const linked = await mcpLinkedClientIds(
      [CLIENT_ID, UNLINKED_CLIENT_ID, 'never-registered'],
      mcpResource,
    )
    expect([...linked]).toEqual([CLIENT_ID])
    // A plain OAuth client without a resource link is NOT an integration.
    expect(linked.has(UNLINKED_CLIENT_ID)).toBe(false)
    expect(linked.has('never-registered')).toBe(false)
  })

  test('an empty input short-circuits to an empty set', async () => {
    expect([...(await mcpLinkedClientIds([], mcpResource))]).toEqual([])
  })
})
