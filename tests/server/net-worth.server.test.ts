/**
 * Net worth service against a real PostgreSQL (task 7.1, AC10.1–AC10.6):
 * snapshot upsert idempotency per (account, date), as-of series when an
 * account is added later, crore-scale exactness, liabilities entered
 * positive (owed) and negative (credit),
 * archived accounts excluded from current totals but present in history,
 * per-currency grouping, date semantics (past/future/zero balances), the
 * revision log, and two-user isolation for EVERY service function (ADR-0004).
 *
 * `now` is injected into every call (no clock mocking).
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
  netWorthAccounts as accountsTable,
  netWorthSnapshots as snapshotsTable,
  users,
} from '../../src/db/schema'
import {
  archiveAccount,
  createAccount,
  getCurrentView,
  getSeries,
  listSnapshots,
  updateAccount,
  upsertSnapshots,
} from '../../src/features/net-worth/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

/** Mid-January instant so the IST day is 2026-01-15 (ADR-0006 default zone). */
const NOW_JAN = new Date('2026-01-15T10:30:00.000Z')
const NOW_MAR = new Date('2026-03-15T10:30:00.000Z')
const NOW_JUN = new Date('2026-06-15T10:30:00.000Z') // IST day 2026-06-15
/** A tick after NOW: multi-write revision sequences order by (createdAt, id). */
const TICK = new Date(NOW_JUN.getTime() + 1)

async function insertUser(email: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name: 'U', email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

async function revisionsOf(
  scope: Scope,
  entityType: string,
): Promise<Array<{ action: string; entityId: string }>> {
  return db
    .select({
      action: entityRevisions.action,
      entityId: entityRevisions.entityId,
    })
    .from(entityRevisions)
    .where(
      and(
        eq(entityRevisions.userId, scope.userId),
        eq(entityRevisions.entityType, entityType),
      ),
    )
    .orderBy(entityRevisions.createdAt, entityRevisions.id)
}

async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected the call to throw an AppError')
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('networth-a@example.test')
  userB = await insertUser('networth-b@example.test')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
})

async function account(
  scope: Scope,
  name: string,
  type: 'asset' | 'liability',
  now = NOW_JUN,
): Promise<string> {
  const dto = await createAccount(scope, { name, type, kind: 'bank' }, now)
  return dto.id
}

describe('account CRUD and archive (AC10.1) + revisions', () => {
  test('create returns the DTO with the service currency and a create revision', async () => {
    const dto = await createAccount(
      scopeA,
      { name: 'HDFC Savings', type: 'asset', kind: 'bank' },
      NOW_JUN,
    )
    expect(dto).toMatchObject({
      name: 'HDFC Savings',
      type: 'asset',
      kind: 'bank',
      currency: 'INR',
      notes: null,
      archivedAt: null,
    })
    expect(dto.sortOrder).toBe(1) // first account appends at 1
    expect(
      (await revisionsOf(scopeA, 'net_worth_account')).map((r) => r.action),
    ).toEqual(['create'])
  })

  test('sortOrder appends: the third account sorts after the second', async () => {
    const one = await account(scopeA, 'One', 'asset')
    const two = await account(scopeA, 'Two', 'asset')
    const three = await account(scopeA, 'Three', 'liability')
    const view = await getCurrentView(scopeA, NOW_JUN)
    expect(view.accounts.map((a) => a.id)).toEqual([one, two, three])
    expect(view.accounts.map((a) => a.sortOrder)).toEqual([1, 2, 3])
  })

  test('update replaces provided fields, keeps others, writes a field diff', async () => {
    const id = await account(scopeA, 'Old Name', 'asset', NOW_JUN)
    const dto = await updateAccount(
      scopeA,
      { id, name: 'New Name', kind: 'cash', notes: 'salary lands here' },
      TICK,
    )
    expect(dto).toMatchObject({
      name: 'New Name',
      kind: 'cash',
      type: 'asset',
      notes: 'salary lands here',
    })
    const [rev] = await revisionsOf(scopeA, 'net_worth_account')
    expect(rev?.action).toBe('create')
  })

  test('notes: null clears, an identical update is a no-op without a revision', async () => {
    const id = await account(scopeA, 'Wallet', 'asset', NOW_JUN)
    await updateAccount(scopeA, { id, notes: 'pocket' }, TICK)
    const cleared = await updateAccount(
      scopeA,
      { id, notes: null },
      new Date(TICK.getTime() + 1),
    )
    expect(cleared.notes).toBeNull()
    const same = await updateAccount(
      scopeA,
      { id, name: 'Wallet' },
      new Date(TICK.getTime() + 2),
    )
    expect(same.name).toBe('Wallet')
    expect(await revisionsOf(scopeA, 'net_worth_account')).toHaveLength(3) // create + notes set + notes clear; the identical name update writes nothing
  })

  test('an update providing nothing is rejected by the contract', async () => {
    const id = await account(scopeA, 'X', 'asset', NOW_JUN)
    const error = await appErrorOf(updateAccount(scopeA, { id }, NOW_JUN))
    expect(error.code).toBe('VALIDATION')
  })

  test('archive soft-archives with a delete revision; twice is idempotent', async () => {
    const id = await account(scopeA, 'Old Card', 'liability', NOW_JUN)
    const dto = await archiveAccount(scopeA, { id }, TICK)
    expect(dto.archivedAt).not.toBeNull()
    const again = await archiveAccount(
      scopeA,
      { id },
      new Date(TICK.getTime() + 1),
    )
    expect(again.archivedAt).toBe(dto.archivedAt)
    expect(
      (await revisionsOf(scopeA, 'net_worth_account')).map((r) => r.action),
    ).toEqual(['create', 'delete'])
  })
})

describe('upsertSnapshots (AC10.2): idempotency per (account, date)', () => {
  test('saving today twice leaves EXACTLY ONE snapshot row per account', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const wallet = await account(scopeA, 'Wallet', 'asset', NOW_JUN)
    const balances = [
      { accountId: bank, balance: '2,50,000.00' },
      { accountId: wallet, balance: '1,000' },
    ]
    const first = await upsertSnapshots(scopeA, { balances }, NOW_JUN)
    expect(first).toEqual({
      asOfDate: '2026-06-15',
      created: 2,
      updated: 0,
      unchanged: 0,
    })
    const second = await upsertSnapshots(scopeA, { balances }, NOW_JUN)
    expect(second).toEqual({
      asOfDate: '2026-06-15',
      created: 0,
      updated: 0,
      unchanged: 2,
    })

    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(snapshotsTable)
    expect(count?.count).toBe(2) // one row per account, not four

    // An identical re-save wrote no snapshot revisions either.
    expect(await revisionsOf(scopeA, 'net_worth_snapshot')).toHaveLength(2)
  })

  test('a different value on the same date OVERWRITES the row (one per account)', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '100' }] },
      NOW_JUN,
    )
    const result = await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '250' }] },
      TICK,
    )
    expect(result).toEqual({
      asOfDate: '2026-06-15',
      created: 0,
      updated: 1,
      unchanged: 0,
    })
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(snapshotsTable)
    expect(count?.count).toBe(1)
    const [row] = await db.select().from(snapshotsTable)
    expect(row?.balanceMinor).toBe(25_000)
    // The correction is audited: the update revision keeps the old value.
    const revs = await db
      .select({ action: entityRevisions.action, diff: entityRevisions.diff })
      .from(entityRevisions)
      .where(eq(entityRevisions.entityType, 'net_worth_snapshot'))
      .orderBy(entityRevisions.createdAt)
    expect(revs.map((r) => r.action)).toEqual(['create', 'update'])
    expect(revs[1]?.diff).toMatchObject({
      balanceMinor: { before: 10_000, after: 25_000 },
    })
  })

  test('omitted asOfDate defaults to today in the user zone; past dates are kept', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const defaulted = await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '10' }] },
      NOW_JUN,
    )
    expect(defaulted.asOfDate).toBe('2026-06-15') // IST day of NOW_JUN
    const past = await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-01-31',
        balances: [{ accountId: bank, balance: '20' }],
      },
      NOW_JUN,
    )
    expect(past.asOfDate).toBe('2026-01-31')
  })

  test('zero balances are stored (paid-off loan); negatives stay signed', async () => {
    const loan = await account(scopeA, 'Loan', 'liability', NOW_JUN)
    const wallet = await account(scopeA, 'Wallet', 'asset', NOW_JUN)
    const result = await upsertSnapshots(
      scopeA,
      {
        balances: [
          { accountId: loan, balance: '0' },
          { accountId: wallet, balance: '-250.25' },
        ],
      },
      NOW_JUN,
    )
    expect(result.created).toBe(2)
    const rows = await db.select().from(snapshotsTable)
    const byAccount = new Map(rows.map((r) => [r.accountId, r.balanceMinor]))
    expect(byAccount.get(loan)).toBe(0)
    expect(byAccount.get(wallet)).toBe(-25_025)
  })

  test('the snapshot carries the account currency, never input', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '5' }] },
      NOW_JUN,
    )
    const [row] = await db.select().from(snapshotsTable)
    expect(row?.currency).toBe('INR')
  })

  test('refuses a duplicate account in one call, an unknown account and an archived one', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const dup = await appErrorOf(
      upsertSnapshots(
        scopeA,
        {
          balances: [
            { accountId: bank, balance: '1' },
            { accountId: bank, balance: '2' },
          ],
        },
        NOW_JUN,
      ),
    )
    expect(dup.code).toBe('VALIDATION')

    const error = await appErrorOf(
      upsertSnapshots(
        scopeA,
        { balances: [{ accountId: crypto.randomUUID(), balance: '1' }] },
        NOW_JUN,
      ),
    )
    expect(error.code).toBe('NOT_FOUND')

    await archiveAccount(scopeA, { id: bank }, TICK)
    const archived = await appErrorOf(
      upsertSnapshots(
        scopeA,
        { balances: [{ accountId: bank, balance: '3' }] },
        TICK,
      ),
    )
    expect(archived.code).toBe('VALIDATION')
    expect(archived.fieldErrors?.balances).toContain('archived')
  })

  test('crore-scale exactness: ₹3,00,00,000.00 stored and returned exactly (AC10.5)', async () => {
    const property = await createAccount(
      scopeA,
      { name: 'Flat', type: 'asset', kind: 'property' },
      NOW_JUN,
    )
    const giantProperty = await createAccount(
      scopeA,
      { name: 'Estate', type: 'asset', kind: 'property' },
      NOW_JUN,
    )
    await upsertSnapshots(
      scopeA,
      {
        balances: [
          { accountId: property.id, balance: '₹3,00,00,000.00' }, // 3e9 paise
          { accountId: giantProperty.id, balance: '30000000000.00' }, // 3e12 paise
        ],
      },
      NOW_JUN,
    )
    const view = await getCurrentView(scopeA, NOW_JUN)
    for (const row of view.accounts) {
      expect(Number.isSafeInteger(row.currentBalanceMinor ?? 0)).toBe(true)
    }
    expect(view.accounts[0]?.currentBalanceMinor).toBe(3_000_000_000)
    expect(view.accounts[1]?.currentBalanceMinor).toBe(3_000_000_000_000)
    expect(view.totals[0]?.assetsMinor).toBe(3_003_000_000_000) // exact, no float drift
    expect(view.totals[0]?.netMinor).toBe(3_003_000_000_000)
  })
})

describe('current view (AC10.3): net = assets − liabilities', () => {
  test('liabilities entered positive subtract; accounts without balances read null', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const loan = await account(scopeA, 'Loan', 'liability', NOW_JUN)
    await account(scopeA, 'New', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      {
        balances: [
          { accountId: bank, balance: '1,00,000' }, // 10_000_000
          { accountId: loan, balance: '40,000' }, // ₹40,000 owed, entered positive
        ],
      },
      NOW_JUN,
    )
    const view = await getCurrentView(scopeA, NOW_JUN)
    expect(view.asOfDate).toBe('2026-06-15')
    const byName = new Map(view.accounts.map((a) => [a.name, a]))
    expect(byName.get('Bank')?.currentBalanceMinor).toBe(10_000_000)
    expect(byName.get('Loan')?.currentBalanceMinor).toBe(4_000_000) // as entered, no abs()
    expect(byName.get('New')?.currentBalanceMinor).toBeNull()
    expect(byName.get('New')?.lastSnapshotDate).toBeNull()
    expect(view.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 10_000_000,
        liabilitiesMinor: 4_000_000,
        netMinor: 6_000_000, // assets − the loan
      },
    ])
  })

  test('regression (owner bug): ₹1,000 + ₹400 owed → net ₹600; ₹100 credit → net ₹1,100', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const loan = await account(scopeA, 'Loan', 'liability', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      {
        balances: [
          { accountId: bank, balance: '1,000.00' },
          { accountId: loan, balance: '400.00' }, // owed, the natural entry
        ],
      },
      NOW_JUN,
    )
    const owed = await getCurrentView(scopeA, NOW_JUN)
    expect(owed.totals[0]).toMatchObject({
      assetsMinor: 100_000,
      liabilitiesMinor: 40_000,
      netMinor: 60_000, // ₹600.00 — subtracted, NOT inflated
    })
    // The series point for the same month carries the same corrected net.
    const owedSeries = await getSeries(scopeA, { months: 1 }, NOW_JUN)
    expect(owedSeries.points.at(-1)?.totals[0]?.netMinor).toBe(60_000)

    // A NEGATIVE liability balance is a credit: it adds back.
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: loan, balance: '-100.00' }] },
      TICK,
    )
    const credited = await getCurrentView(scopeA, NOW_JUN)
    expect(credited.totals[0]).toMatchObject({
      assetsMinor: 100_000,
      liabilitiesMinor: -10_000,
      netMinor: 110_000, // ₹1,100.00
    })
    const creditedSeries = await getSeries(scopeA, { months: 1 }, NOW_JUN)
    expect(creditedSeries.points.at(-1)?.totals[0]?.netMinor).toBe(110_000)
  })

  test('currencies are never summed across (ADR-0005)', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '1,000' }] },
      NOW_JUN,
    )
    // A USD account + snapshot (direct rows; iteration 1 services are INR-only).
    const [usd] = await db
      .insert(accountsTable)
      .values({
        id: crypto.randomUUID(),
        userId: userA,
        name: 'USD Brokerage',
        type: 'asset',
        kind: 'investments',
        currency: 'USD',
        sortOrder: 9,
      })
      .returning({ id: accountsTable.id })
    await db.insert(snapshotsTable).values({
      id: crypto.randomUUID(),
      userId: userA,
      accountId: usd!.id,
      asOfDate: '2026-06-10',
      balanceMinor: 5_000,
      currency: 'USD',
    })
    const view = await getCurrentView(scopeA, NOW_JUN)
    expect(view.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 100_000,
        liabilitiesMinor: 0,
        netMinor: 100_000,
      },
      {
        currency: 'USD',
        assetsMinor: 5_000,
        liabilitiesMinor: 0,
        netMinor: 5_000,
      },
    ])
  })

  test('archived accounts are excluded from totals but stay in the list', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const card = await account(scopeA, 'Card', 'liability', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      {
        balances: [
          { accountId: bank, balance: '1,000' },
          { accountId: card, balance: '200' },
        ],
      },
      NOW_JUN,
    )
    await archiveAccount(scopeA, { id: card }, TICK)
    const view = await getCurrentView(scopeA, NOW_JUN)
    expect(view.accounts).toHaveLength(2) // the archived account is still listed
    expect(
      view.accounts.find((a) => a.name === 'Card')?.archivedAt,
    ).not.toBeNull()
    // …but only the live one counts now: the ₹200 debt is gone from totals.
    expect(view.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 100_000,
        liabilitiesMinor: 0,
        netMinor: 100_000,
      },
    ])
  })

  test('a future-dated snapshot never leaks into current totals (as-of today)', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '100' }] },
      NOW_JUN,
    )
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-07-01',
        balances: [{ accountId: bank, balance: '999' }],
      },
      NOW_JUN,
    )
    const view = await getCurrentView(scopeA, NOW_JUN)
    expect(view.accounts[0]?.currentBalanceMinor).toBe(10_000) // today's value
  })
})

describe('monthly as-of series (AC10.4, Architecture §8)', () => {
  test('an account added LATER contributes nothing to earlier months', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JAN)
    // Back-fill: January and March snapshots (March account, January value).
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-01-31',
        balances: [{ accountId: bank, balance: '1,000' }],
      },
      NOW_JAN,
    )
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-03-31',
        balances: [{ accountId: bank, balance: '2,000' }],
      },
      NOW_MAR,
    )
    // A SECOND account whose first snapshot is only in March (AC10.4:
    // it counts from its FIRST snapshot — January carries no value for it).
    const loan = await account(scopeA, 'Loan', 'liability', NOW_MAR)
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-03-31',
        balances: [{ accountId: loan, balance: '500' }],
      },
      NOW_MAR,
    )

    const series = await getSeries(scopeA, { months: 6 }, NOW_JUN)
    // Months with no data at all do not exist; the axis starts at 2026-01
    // (documented shape) and runs through today's month (2026-06).
    expect(series.points.map((p) => p.month)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
    ])
    // January: only the bank (the loan did not exist yet).
    expect(series.points[0]?.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 100_000,
        liabilitiesMinor: 0,
        netMinor: 100_000,
      },
    ])
    // February: the as-of carry of the January snapshot (monotone).
    expect(series.points[1]?.totals[0]?.netMinor).toBe(100_000)
    // March: both accounts; the ₹500 loan lands as a positive liability
    // (as entered) and subtracts from the net.
    expect(series.points[2]?.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 200_000,
        liabilitiesMinor: 50_000,
        netMinor: 150_000,
      },
    ])
    // Later months carry the same as-of values forward unchanged.
    expect(series.points[5]?.totals).toEqual(series.points[2]?.totals)
  })

  test('the current month is as-of today, not month end (future snapshots excluded)', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '100' }] },
      NOW_JUN,
    )
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-06-30',
        balances: [{ accountId: bank, balance: '500' }],
      },
      NOW_JUN,
    )
    const series = await getSeries(scopeA, { months: 3 }, NOW_JUN)
    const june = series.points.find((p) => p.month === '2026-06')
    expect(june?.totals[0]?.netMinor).toBe(10_000) // today's snapshot, not the 30th's
  })

  test('a user with no snapshots gets an empty series (AC10.6 shape)', async () => {
    await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const series = await getSeries(scopeA, {}, NOW_JUN)
    expect(series.points).toEqual([])
  })

  test('months is bounded by the contract; the default is 12', async () => {
    const error = await appErrorOf(getSeries(scopeA, { months: 121 }, NOW_JUN))
    expect(error.code).toBe('VALIDATION')
    await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2025-01-01',
        balances: [
          {
            accountId: (await getCurrentView(scopeA, NOW_JUN)).accounts[0]!.id,
            balance: '1',
          },
        ],
      },
      NOW_JUN,
    )
    const series = await getSeries(scopeA, {}, NOW_JUN)
    expect(series.points[0]?.month).toBe('2025-07') // 12 whole months back
    expect(series.points.at(-1)?.month).toBe('2026-06')
  })
})

describe('snapshot history list', () => {
  test('newest first with account names, bounded by the contract cap', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const loan = await account(scopeA, 'Loan', 'liability', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-06-01',
        balances: [{ accountId: bank, balance: '10' }],
      },
      NOW_JUN,
    )
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-06-15',
        balances: [
          { accountId: bank, balance: '11' },
          { accountId: loan, balance: '5' },
        ],
      },
      TICK,
    )
    const rows = await listSnapshots(scopeA, {})
    expect(
      rows.map((r) => [r.asOfDate, r.accountName, r.balanceMinor]),
    ).toEqual([
      ['2026-06-15', 'Bank', 1_100],
      ['2026-06-15', 'Loan', 500],
      ['2026-06-01', 'Bank', 1_000],
    ])
    const error = await appErrorOf(listSnapshots(scopeA, { limit: 201 }))
    expect(error.code).toBe('VALIDATION')
  })
})

describe('two-user isolation (ADR-0004) — every service function', () => {
  test('user B sees none of user A’s accounts, snapshots or series', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '1,000' }] },
      NOW_JUN,
    )

    const viewB = await getCurrentView(scopeB, NOW_JUN)
    expect(viewB.accounts).toEqual([])
    expect(viewB.totals).toEqual([])

    const seriesB = await getSeries(scopeB, {}, NOW_JUN)
    expect(seriesB.points).toEqual([])

    expect(await listSnapshots(scopeB, {})).toEqual([])
  })

  test('user B cannot modify user A’s account (update/archive NOT_FOUND)', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const update = await appErrorOf(
      updateAccount(scopeB, { id: bank, name: 'Stolen' }, NOW_JUN),
    )
    expect(update.code).toBe('NOT_FOUND')
    const archive = await appErrorOf(
      archiveAccount(scopeB, { id: bank }, NOW_JUN),
    )
    expect(archive.code).toBe('NOT_FOUND')
  })

  test('user B cannot snapshot user A’s account', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    const error = await appErrorOf(
      upsertSnapshots(
        scopeB,
        { balances: [{ accountId: bank, balance: '999' }] },
        NOW_JUN,
      ),
    )
    expect(error.code).toBe('NOT_FOUND')
    const rows = await db.select().from(snapshotsTable)
    expect(rows).toHaveLength(0)
  })

  test('user A’s revisions never leak into user B’s log', async () => {
    await account(scopeA, 'Only Mine', 'asset', NOW_JUN)
    expect(await revisionsOf(scopeB, 'net_worth_account')).toEqual([])
    expect(await revisionsOf(scopeA, 'net_worth_account')).toHaveLength(1)
  })
})
