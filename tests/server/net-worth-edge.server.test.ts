/**
 * Net-worth service edges (task 7.3) — the gaps the 7.1 acceptance file does
 * not cover. Pins the implemented semantics for:
 * - partial saves (a subset payload leaves omitted accounts' same-date
 *   snapshots untouched) and ALL-or-nothing atomicity (a refusal mid-payload
 *   — contract, unknown id, FOREIGN account — rolls the whole save back);
 * - the as-of clamp under injected time travel: a future-dated snapshot is
 *   invisible to current/series reads until "today" reaches its date, while
 *   the history list stays the raw audit trail;
 * - series window edges: months:1 / months:120, month-boundary attribution
 *   (the 1st belongs to the new month, the month end to its own) and an
 *   account archived mid-window (kept in every series month, dropped from
 *   current totals);
 * - per-currency series totals and the strict no-currency input;
 * - the ±999999999999999-paise input ceiling stored and summed exactly;
 * - the default snapshot date computed in the USER's zone (ADR-0006);
 * - two-user ownership edges (guess-proof, same-date cross-user writes).
 *
 * `now` is injected into every call (no clock mocking); ADR-0013 idiom.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { eq, sql } from 'drizzle-orm'

import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import {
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
  upsertSnapshots,
} from '../../src/features/net-worth/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW_JAN = new Date('2026-01-15T10:30:00.000Z') // IST day 2026-01-15
const NOW_MAR = new Date('2026-03-15T10:30:00.000Z')
const NOW_JUN = new Date('2026-06-15T10:30:00.000Z') // IST day 2026-06-15
/** 2026-06-20 10:30Z → IST day 2026-06-20 (the clamp "catches up" instant). */
const NOW_JUN20 = new Date('2026-06-20T10:30:00.000Z')
/** 2026-06-15 22:30Z → IST day 2026-06-16 but NEW YORK day 2026-06-15. */
const NOW_TZ = new Date('2026-06-15T22:30:00.000Z')

async function insertUser(email: string, timeZone?: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      name: 'U',
      email,
      emailVerified: true,
      ...(timeZone ? { timeZone } : {}),
    })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

async function snapshotCount(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(snapshotsTable)
  return row?.count ?? 0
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
  userA = await insertUser('networth-edge-a@example.test')
  userB = await insertUser('networth-edge-b@example.test')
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

describe('partial saves (AC10.2 subset semantics)', () => {
  test('a subset payload leaves the omitted account’s same-date snapshot untouched', async () => {
    const bank = await account(scopeA, 'Bank', 'asset')
    const wallet = await account(scopeA, 'Wallet', 'asset')
    await upsertSnapshots(
      scopeA,
      {
        balances: [
          { accountId: bank, balance: '100' },
          { accountId: wallet, balance: '200' },
        ],
      },
      NOW_JUN,
    )
    // The form only re-submits ONE account's corrected value.
    const result = await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '300' }] },
      NOW_JUN,
    )
    expect(result).toEqual({
      asOfDate: '2026-06-15',
      created: 0,
      updated: 1,
      unchanged: 0,
    })

    const rows = await db.select().from(snapshotsTable)
    expect(rows).toHaveLength(2) // the wallet's row was NOT deleted or duplicated
    const byAccount = new Map(rows.map((r) => [r.accountId, r.balanceMinor]))
    expect(byAccount.get(bank)).toBe(30_000)
    expect(byAccount.get(wallet)).toBe(20_000) // absent entry → previous value kept
  })
})

describe('atomicity: a refusal mid-payload writes nothing', () => {
  test('an invalid balance anywhere refuses the WHOLE call (contract first)', async () => {
    const bank = await account(scopeA, 'Bank', 'asset')
    const error = await appErrorOf(
      upsertSnapshots(
        scopeA,
        {
          balances: [
            { accountId: bank, balance: '100' },
            { accountId: bank, balance: '1.234' }, // 3 decimals
          ],
        },
        NOW_JUN,
      ),
    )
    expect(error.code).toBe('VALIDATION')
    expect(await snapshotCount()).toBe(0) // the valid entry was not written either
  })

  test('an unknown id after a valid entry rolls the save back', async () => {
    const bank = await account(scopeA, 'Bank', 'asset')
    const error = await appErrorOf(
      upsertSnapshots(
        scopeA,
        {
          balances: [
            { accountId: bank, balance: '100' },
            { accountId: crypto.randomUUID(), balance: '200' },
          ],
        },
        NOW_JUN,
      ),
    )
    expect(error.code).toBe('NOT_FOUND')
    expect(await snapshotCount()).toBe(0) // one transaction: all or nothing
  })
})

describe('as-of clamp with injected time travel (AC10.3/AC10.4)', () => {
  test('a future-dated snapshot surfaces only when today reaches its date', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: bank, balance: '100' }] },
      NOW_JUN,
    )
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-06-20',
        balances: [{ accountId: bank, balance: '999' }],
      },
      NOW_JUN, // the 20th is still in the future at this instant
    )

    // Before: current and series see only the 15th's value.
    const before = await getCurrentView(scopeA, NOW_JUN)
    expect(before.accounts[0]?.currentBalanceMinor).toBe(10_000)
    expect(before.accounts[0]?.lastSnapshotDate).toBe('2026-06-15')
    const seriesBefore = await getSeries(scopeA, { months: 3 }, NOW_JUN)
    expect(seriesBefore.points[0]?.month).toBe('2026-06')
    expect(seriesBefore.points[0]?.totals[0]?.netMinor).toBe(10_000)

    // After (now = 2026-06-20): the future snapshot is THE current balance.
    const after = await getCurrentView(scopeA, NOW_JUN20)
    expect(after.accounts[0]?.currentBalanceMinor).toBe(99_900)
    expect(after.accounts[0]?.lastSnapshotDate).toBe('2026-06-20')
    const seriesAfter = await getSeries(scopeA, { months: 3 }, NOW_JUN20)
    expect(seriesAfter.points.at(-1)?.totals[0]?.netMinor).toBe(99_900)

    // The history list is the raw audit trail: BOTH rows are listed even
    // while one is still future-dated (the clamp applies to reads-as-of,
    // not to history).
    expect((await listSnapshots(scopeA, {})).map((r) => r.asOfDate)).toEqual([
      '2026-06-20',
      '2026-06-15',
    ])
  })
})

describe('series window edges (AC10.4)', () => {
  test('months:1 is exactly the current month; months:120 starts at the oldest data', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      { asOfDate: '2025-06-01', balances: [{ accountId: bank, balance: '1' }] },
      NOW_JUN,
    )
    const oneMonth = await getSeries(scopeA, { months: 1 }, NOW_JUN)
    expect(oneMonth.points.map((p) => p.month)).toEqual(['2026-06'])

    const full = await getSeries(scopeA, { months: 120 }, NOW_JUN)
    expect(full.points).toHaveLength(13) // 2025-06 … 2026-06, only months with data
    expect(full.points[0]?.month).toBe('2025-06')
    expect(full.points[0]?.totals[0]?.netMinor).toBe(100) // the '1' rupee snapshot
    expect(full.points.at(-1)?.month).toBe('2026-06')
  })

  test('month attribution: the 1st belongs to the new month, the month end to its own', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JAN)
    // 2026-02 is NOT a leap month: its month end is the 28th.
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-02-01',
        balances: [{ accountId: bank, balance: '100' }],
      },
      NOW_JAN,
    )
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-02-28',
        balances: [{ accountId: bank, balance: '200' }],
      },
      NOW_JAN,
    )
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-03-01',
        balances: [{ accountId: bank, balance: '300' }],
      },
      NOW_JAN,
    )
    const series = await getSeries(scopeA, { months: 3 }, NOW_MAR)
    // January has no point: 2026-02-01 misses its month end by one day.
    expect(series.points.map((p) => p.month)).toEqual(['2026-02', '2026-03'])
    // February closes on the 28th's value (latest ≤ its month end).
    expect(series.points[0]?.totals[0]?.netMinor).toBe(20_000)
    // The 1st of March is March's value, not February's.
    expect(series.points[1]?.totals[0]?.netMinor).toBe(30_000)
  })

  test('archived mid-window: every series month keeps the last snapshot, current totals drop it', async () => {
    const bank = await account(scopeA, 'Bank', 'asset', NOW_JAN)
    const card = await account(scopeA, 'Card', 'liability', NOW_JAN)
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-01-31',
        balances: [
          { accountId: bank, balance: '1,000' },
          { accountId: card, balance: '200' },
        ],
      },
      NOW_JAN,
    )
    await archiveAccount(scopeA, { id: card }, NOW_MAR)

    const series = await getSeries(scopeA, { months: 6 }, NOW_JUN)
    expect(series.points.map((p) => p.month)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
    ])
    // The card's LAST snapshot (₹200 owed, entered positive) rides the as-of
    // carry through every later month — archive changes CURRENT totals,
    // never history.
    for (const point of series.points) {
      expect(point.totals).toEqual([
        {
          currency: 'INR',
          assetsMinor: 100_000,
          liabilitiesMinor: 20_000,
          netMinor: 80_000,
        },
      ])
    }

    const view = await getCurrentView(scopeA, NOW_JUN)
    expect(view.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 100_000,
        liabilitiesMinor: 0,
        netMinor: 100_000,
      },
    ])
    // …and the history table still lists the archived card's snapshot.
    const history = await listSnapshots(scopeA, {})
    expect(history.find((r) => r.accountId === card)).toMatchObject({
      asOfDate: '2026-01-31',
      balanceMinor: 20_000,
    })
  })
})

describe('currency discipline (ADR-0005)', () => {
  test('series totals stay per-currency; the payload cannot smuggle a currency', async () => {
    const bank = await account(scopeA, 'Bank', 'asset')
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-06-01',
        balances: [{ accountId: bank, balance: '1,000' }],
      },
      NOW_JUN,
    )
    // A second account in another currency (iteration-1 services are INR-only,
    // so the row arrives directly — same shape as the 7.1 file's USD test).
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
      asOfDate: '2026-06-01',
      balanceMinor: 5_000,
      currency: 'USD',
    })

    // The save contract has no currency field: sending one is a refusal —
    // the snapshot takes the ACCOUNT's currency, never client input.
    const smuggled = await appErrorOf(
      upsertSnapshots(
        scopeA,
        { balances: [{ accountId: bank, balance: '5', currency: 'USD' }] },
        NOW_JUN,
      ),
    )
    expect(smuggled.code).toBe('VALIDATION')

    const series = await getSeries(scopeA, { months: 2 }, NOW_JUN)
    expect(series.points.map((p) => p.month)).toEqual(['2026-06'])
    // Two currencies, two totals, never mixed — sorted by currency code.
    expect(series.points[0]?.totals).toEqual([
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
})

describe('balance ceiling (AC10.5 at the exactness edge)', () => {
  test('±999,999,999,999,999 paise store and aggregate exactly', async () => {
    const edge = '9999999999999.99' // 13 rupee digits → 999999999999999 paise
    const one = await account(scopeA, 'Edge One', 'asset')
    const two = await account(scopeA, 'Edge Two', 'asset')
    const loan = await account(scopeA, 'Edge Loan', 'liability')
    await upsertSnapshots(
      scopeA,
      {
        balances: [
          { accountId: one, balance: edge },
          { accountId: two, balance: edge },
          { accountId: loan, balance: edge },
        ],
      },
      NOW_JUN,
    )
    const view = await getCurrentView(scopeA, NOW_JUN)
    const byName = new Map(view.accounts.map((a) => [a.name, a]))
    expect(
      Number.isSafeInteger(byName.get('Edge One')?.currentBalanceMinor ?? 0),
    ).toBe(true)
    expect(byName.get('Edge One')?.currentBalanceMinor).toBe(
      999_999_999_999_999,
    )
    expect(byName.get('Edge Loan')?.currentBalanceMinor).toBe(
      999_999_999_999_999,
    )
    expect(view.totals).toEqual([
      {
        currency: 'INR',
        assetsMinor: 1_999_999_999_999_998, // SQL ::bigint sum, still exact
        liabilitiesMinor: 999_999_999_999_999, // owed, entered positive
        netMinor: 999_999_999_999_999, // assets − liabilities, exact
      },
    ])
  })

  test('one rupee-digit more than the ceiling is refused by the service, nothing written', async () => {
    const bank = await account(scopeA, 'Bank', 'asset')
    // 1e13 rupees = 1e15 paise: BELOW MAX_AMOUNT_MINOR yet refused — the
    // 13-digit parse rule is the real boundary (pinned in the unit contract).
    for (const text of ['10000000000000', '-10000000000000']) {
      const error = await appErrorOf(
        upsertSnapshots(
          scopeA,
          { balances: [{ accountId: bank, balance: text }] },
          NOW_JUN,
        ),
      )
      expect(error.code).toBe('VALIDATION')
    }
    expect(await snapshotCount()).toBe(0)
  })
})

describe('the default snapshot date is the USER zone’s day (ADR-0006)', () => {
  test('one instant, two zones: IST says the 16th, New York says the 15th', async () => {
    const ist = await account(scopeA, 'IST Bank', 'asset', NOW_TZ)
    const nyUser = await insertUser(
      'networth-edge-ny@example.test',
      'America/New_York',
    )
    const nyScope: Scope = { userId: nyUser }
    const ny = await account(nyScope, 'NY Bank', 'asset', NOW_TZ)

    const istResult = await upsertSnapshots(
      scopeA,
      { balances: [{ accountId: ist, balance: '1' }] },
      NOW_TZ,
    )
    const nyResult = await upsertSnapshots(
      nyScope,
      { balances: [{ accountId: ny, balance: '1' }] },
      NOW_TZ,
    )
    expect(istResult.asOfDate).toBe('2026-06-16')
    expect(nyResult.asOfDate).toBe('2026-06-15')

    const rows = await db.select().from(snapshotsTable)
    const byAccount = new Map(rows.map((r) => [r.accountId, r.asOfDate]))
    expect(byAccount.get(ist)).toBe('2026-06-16')
    expect(byAccount.get(ny)).toBe('2026-06-15')
  })
})

describe('two-user ownership edges (ADR-0004)', () => {
  test('a foreign accountId inside an owned payload refuses and writes nothing', async () => {
    const mine = await account(scopeA, 'Mine', 'asset', NOW_JUN)
    const theirs = await account(scopeB, 'Theirs', 'asset', NOW_JUN)
    const error = await appErrorOf(
      upsertSnapshots(
        scopeA,
        {
          balances: [
            { accountId: mine, balance: '100' },
            { accountId: theirs, balance: '999' }, // guessed / stolen id
          ],
        },
        NOW_JUN,
      ),
    )
    expect(error.code).toBe('NOT_FOUND') // refused, not silently created
    expect(await snapshotCount()).toBe(0) // and not half-written
    const theirsRows = await db
      .select()
      .from(snapshotsTable)
      .where(eq(snapshotsTable.accountId, theirs))
    expect(theirsRows).toHaveLength(0)
  })

  test('user B’s save on the same DATE cannot touch user A’s row for that date', async () => {
    const mine = await account(scopeA, 'Mine', 'asset', NOW_JUN)
    const theirs = await account(scopeB, 'Theirs', 'asset', NOW_JUN)
    await upsertSnapshots(
      scopeA,
      {
        asOfDate: '2026-06-15',
        balances: [{ accountId: mine, balance: '100' }],
      },
      NOW_JUN,
    )
    // Same (date) key, different user: the composite (account, user) scope
    // keeps the rows apart.
    await upsertSnapshots(
      scopeB,
      {
        asOfDate: '2026-06-15',
        balances: [{ accountId: theirs, balance: '555' }],
      },
      NOW_JUN,
    )
    const rows = await db.select().from(snapshotsTable)
    const byAccount = new Map(rows.map((r) => [r.accountId, r.balanceMinor]))
    expect(rows).toHaveLength(2)
    expect(byAccount.get(mine)).toBe(10_000)
    expect(byAccount.get(theirs)).toBe(55_500)
  })
})
