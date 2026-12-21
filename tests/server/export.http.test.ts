/**
 * GET /api/export/transactions.csv over the REAL HTTP stack (task 8.2,
 * AC13.1–AC13.4): a production build served by `vite preview`
 * (tests/helpers/http.ts), the same harness as tests/server/auth.http.test.ts.
 *
 * The preview's DATABASE_URL carries `options=-c search_path=<schema>` so
 * the whole served app is pinned into THIS process's schema; fixtures are
 * seeded straight through testDb and every assertion is on the response
 * (headers + body text) — hand-counted rows for `month=`, a `from/to`
 * range, a `q`+`kind` combination, soft-deleted exclusion and two-user
 * isolation.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { and, eq, inArray } from 'drizzle-orm'

import {
  categories,
  recurringRules,
  tags,
  transactionTags,
  transactions,
  users,
} from '../../src/db/schema'
import { env } from '../../src/lib/env'
import { schemaName, setupTestDb, testDb } from '../helpers/db'
import { startTestServer, type TestServer } from '../helpers/http'

/** Outbox written by the preview's `file` mail provider (absolute on
 * purpose — see auth.http.test.ts for the cwd note). */
const OUTBOX = join(
  fileURLToPath(new URL('../..', import.meta.url)),
  'test-results/export-http-mail-outbox.jsonl',
)

/** The preview server's database URL, pinned into this process's schema. */
const PREVIEW_DB_URL = (() => {
  const url = new URL(env.databaseUrl)
  url.pathname = '/expense_tracker_test'
  url.searchParams.set('options', `-c search_path=${schemaName},public`)
  return url.toString()
})()

const EXPORT_PATH = '/api/export/transactions.csv'
const HEADER_LINE =
  'Date,Type,Category,Amount,Currency,Tags,Notes,Recurring rule,Payment method,Card,Refund,Reporting classification'

interface OutboxMail {
  to: string
  subject: string
  text: string
}

let server: TestServer | undefined

function testServer(): TestServer {
  if (!server) throw new Error('Test server was not started by beforeAll')
  return server
}

/** JSON POST through a simulated proxy with one address per test client. */
function post(
  path: string,
  body: unknown,
  clientIp: string,
): Promise<Response> {
  return fetch(`${testServer().baseUrl}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/json',
      origin: testServer().baseUrl,
      'x-forwarded-for': clientIp,
    },
    body: JSON.stringify(body),
  })
}

/** The session cookie pair ("name=value") a sign-in response set. */
function sessionCookieOf(response: Response): string {
  for (const header of response.headers.getSetCookie()) {
    if (header.includes('better-auth.session_token=')) {
      return header.split(';', 1)[0] ?? ''
    }
  }
  throw new Error('sign-in did not set a session cookie')
}

async function readOutbox(): Promise<OutboxMail[]> {
  try {
    const { readFile } = await import('node:fs/promises')
    const raw = await readFile(OUTBOX, 'utf8')
    return raw
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as OutboxMail)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function waitForMail(
  match: (mail: OutboxMail) => boolean,
): Promise<OutboxMail> {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const hit = (await readOutbox()).find(match)
    if (hit) return hit
    await sleep(250)
  }
  throw new Error(`No matching mail within 10 s (${OUTBOX})`)
}

function firstUrl(text: string): string {
  const match = /https?:\/\/\S+/.exec(text)
  if (!match?.[0]) throw new Error(`No link in mail text: ${text.slice(0, 80)}`)
  return match[0]
}

let emailSeq = 0

function uniqueEmail(): string {
  emailSeq += 1
  return `export-${Date.now()}-${emailSeq}@example.test`
}

/** Sign-up + verification + sign-in → the session cookie for the tests. */
async function signInCookie(email: string, clientIp: string): Promise<string> {
  const signUp = await post(
    '/api/auth/sign-up/email',
    {
      name: 'Export User',
      email,
      password: 'correct horse battery',
    },
    clientIp,
  )
  expect(signUp.status).toBe(200)
  const mail = await waitForMail(
    (candidate) =>
      candidate.to === email && candidate.subject.includes('Verify'),
  )
  const verified = await fetch(firstUrl(mail.text), { redirect: 'manual' })
  expect(verified.status).toBe(302)
  const signIn = await post(
    '/api/auth/sign-in/email',
    {
      email,
      password: 'correct horse battery',
    },
    clientIp,
  )
  expect(signIn.status).toBe(200)
  return sessionCookieOf(signIn)
}

async function userIdOf(email: string): Promise<string> {
  const [row] = await testDb
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
  if (!row) throw new Error(`no user row for ${email}`)
  return row.id
}

async function seedCategory(
  userId: string,
  name: string,
  kind: 'expense' | 'income',
): Promise<string> {
  const [row] = await testDb
    .insert(categories)
    .values({
      id: crypto.randomUUID(),
      userId,
      name,
      kind,
      color: '#3b82f6',
      icon: 'tag',
    })
    .returning({ id: categories.id })
  if (!row) throw new Error('seed category insert returned no row')
  return row.id
}

interface SeedTx {
  date: string
  kind: 'expense' | 'income'
  amountMinor: number
  notes: string | null
  tagNames?: string[]
  recurringRuleTitle?: string
  deleted?: boolean
}

async function seedTransactions(
  userId: string,
  categoryIdByKind: { expense: string; income: string },
  specs: SeedTx[],
): Promise<void> {
  for (const spec of specs) {
    let ruleId: string | null = null
    if (spec.recurringRuleTitle !== undefined) {
      const [rule] = await testDb
        .insert(recurringRules)
        .values({
          id: crypto.randomUUID(),
          userId,
          kind: 'expense',
          title: spec.recurringRuleTitle,
          amountMinor: spec.amountMinor,
          currency: 'INR',
          categoryId: categoryIdByKind.expense,
          frequency: 'monthly',
          startDate: spec.date,
          generateFromDate: spec.date,
          status: 'active',
        })
        .returning({ id: recurringRules.id })
      if (!rule) throw new Error('seed rule insert returned no row')
      ruleId = rule.id
    }
    const [txn] = await testDb
      .insert(transactions)
      .values({
        id: crypto.randomUUID(),
        userId,
        kind: spec.kind,
        amountMinor: spec.amountMinor,
        currency: 'INR',
        date: spec.date,
        categoryId: categoryIdByKind[spec.kind],
        notes: spec.notes,
        recurringRuleId: ruleId,
        deletedAt: spec.deleted === true ? new Date() : null,
      })
      .returning({ id: transactions.id })
    if (!txn) throw new Error('seed transaction insert returned no row')
    if (spec.tagNames?.length) {
      // Insert, then read back by name — the same race-safe shape the repo
      // uses (names are unique per user case-insensitively).
      await testDb
        .insert(tags)
        .values(
          spec.tagNames.map((name) => ({
            id: crypto.randomUUID(),
            userId,
            name,
          })),
        )
        .onConflictDoNothing()
      const tagRows = await testDb
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.userId, userId), inArray(tags.name, spec.tagNames)))
      await testDb.insert(transactionTags).values(
        tagRows.map((tag) => ({
          id: crypto.randomUUID(),
          userId,
          transactionId: txn.id,
          tagId: tag.id,
        })),
      )
    }
  }
}

/** Rows after the BOM and header, in file order. */
function dataLines(body: string): string[] {
  const lines = body.split('\r\n').filter((line) => line !== '')
  return lines.slice(1)
}

/**
 * The body as text with the BOM KEPT: fetch's text() uses "UTF-8 decode",
 * which BOM-sniffs and silently drops the leading EF BB BF — the BOM must
 * be asserted on the raw bytes, so every read goes through the bytes with
 * BOM-preserving decoding (TextDecoder's ignoreBOM option).
 */
async function exportBody(response: Response): Promise<string> {
  const bytes = new Uint8Array(await response.arrayBuffer())
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

function exportUrl(query: Record<string, string> = {}): string {
  const url = new URL(`${testServer().baseUrl}${EXPORT_PATH}`)
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, value)
  return url.toString()
}

async function exportAs(
  cookie: string,
  query: Record<string, string> = {},
): Promise<Response> {
  return fetch(exportUrl(query), { headers: { cookie } })
}

let aliceEmail: string
let bobEmail: string
let aliceCookie: string
let bobCookie: string
let carolCookie: string
let carolCategoryName: string
/** Category names are unique per (user, lower(name)) — suffix them with a
 * run id so re-runs never collide with the 18 sign-up seed categories
 * (which already include a "Groceries"). */
let runCategories: { groceries: string; salary: string; bobFood: string }

beforeAll(async () => {
  await setupTestDb()
  server = await startTestServer({
    DATABASE_URL: PREVIEW_DB_URL,
    EMAIL_PROVIDER: 'file',
    MAIL_OUTBOX_FILE: OUTBOX,
    SIGNUPS_ENABLED: 'true',
  })

  const runId = Date.now().toString(36)
  runCategories = {
    groceries: `Groceries ${runId}`,
    salary: `Salary ${runId}`,
    bobFood: `Bob Food ${runId}`,
  }
  aliceEmail = uniqueEmail()
  bobEmail = uniqueEmail()
  aliceCookie = await signInCookie(aliceEmail, '192.0.2.1')
  bobCookie = await signInCookie(bobEmail, '192.0.2.2')

  // Alice's ledger: December has exactly three LIVE rows (t4 is deleted),
  // January carries the crore-scale income note and a leading-minus note,
  // November keeps the month filter honest.
  const aliceId = await userIdOf(aliceEmail)
  const groceries = await seedCategory(
    aliceId,
    runCategories.groceries,
    'expense',
  )
  const salary = await seedCategory(aliceId, runCategories.salary, 'income')
  await seedTransactions(aliceId, { expense: groceries, income: salary }, [
    {
      date: '2026-12-05',
      kind: 'expense',
      amountMinor: 123_450,
      notes: 'Weekly vegetables',
      tagNames: ['groceries', 'weekly'],
    },
    {
      date: '2026-12-10',
      kind: 'expense',
      amountMinor: 65_000,
      notes: 'December plan',
      recurringRuleTitle: 'Netflix monthly',
    },
    {
      date: '2026-12-20',
      kind: 'expense',
      amountMinor: 50_000,
      notes: '=SUM(A1) from sheet',
    },
    {
      date: '2026-12-25',
      kind: 'expense',
      amountMinor: 10_000,
      notes: 'deleted row',
      deleted: true,
    },
    {
      date: '2026-11-30',
      kind: 'expense',
      amountMinor: 20_000,
      notes: 'last month',
    },
    {
      date: '2026-01-15',
      kind: 'income',
      amountMinor: 30_000_000_000,
      notes: '-refund from FY',
    },
  ])

  // Bob's ledger: must never surface in Alice's export (and vice versa).
  const bobId = await userIdOf(bobEmail)
  const bobFood = await seedCategory(bobId, runCategories.bobFood, 'expense')
  await seedTransactions(bobId, { expense: bobFood, income: bobFood }, [
    {
      date: '2026-12-06',
      kind: 'expense',
      amountMinor: 70_000,
      notes: 'bob only',
    },
  ])

  // Carol's ledger holds the CSV writer's cell-level edge cases in a month
  // of its own (2027-03) so every hand-count above stays untouched: the
  // parseAmount ceiling as an amount, a note that STARTS with a tab, a
  // comma+quote rule title and a tag containing a comma.
  const carolEmail = uniqueEmail()
  carolCookie = await signInCookie(carolEmail, '192.0.2.3')
  const carolId = await userIdOf(carolEmail)
  const carolStuff = await seedCategory(
    carolId,
    `Carol Stuff ${runId}`,
    'expense',
  )
  const carolPay = await seedCategory(carolId, `Carol Pay ${runId}`, 'income')
  carolCategoryName = `Carol Stuff ${runId}`
  await seedTransactions(carolId, { expense: carolStuff, income: carolPay }, [
    {
      date: '2027-03-01',
      kind: 'expense',
      amountMinor: 999_999_999_999_999, // parseAmount's exact ceiling
      notes: '\tpaste from sheet',
    },
    {
      date: '2027-03-02',
      kind: 'expense',
      amountMinor: 1_234,
      notes: 'comma content',
      tagNames: ['q1, 2026'],
      recurringRuleTitle: 'Gym, "Pro" plan',
    },
  ])
})

afterAll(async () => {
  if (server) await server.close()
})

beforeEach(async () => {
  // Fixtures live for the whole file (users are re-created per run via
  // unique emails); the shared schema is cleaned by the fork's other files
  // only through their own unique emails — so no truncateAll here. The
  // outbox, however, must never satisfy a later run's pollers.
  await rm(OUTBOX, { force: true })
})

describe('auth (AC13.3)', () => {
  test('signed-out GET is 401 JSON with no-store', async () => {
    const response = await fetch(exportUrl())
    expect(response.status).toBe(401)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      code: 'UNAUTHORIZED',
      message: 'Please sign in to continue.',
      requestId: expect.any(String),
    })
  })

  test('signed-in GET is 200 CSV with the mandated headers', async () => {
    const response = await exportAs(aliceCookie)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="transactions-all.csv"',
    )
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await exportBody(response)
    expect(body.startsWith('\uFEFF')).toBe(true)
    expect(body.split('\r\n')[0]).toBe(`\uFEFF${HEADER_LINE}`)
    // Every row ends CRLF; exactly Alice's 5 live rows (of 6 seeded — the
    // soft-deleted one must be absent), oldest first.
    const rows = dataLines(body)
    expect(rows).toHaveLength(5)
    expect(
      rows[0]?.startsWith(
        `2026-01-15,income,${runCategories.salary},300000000.00,INR,,'-refund from FY,,cash_bank,,no,income`,
      ),
    ).toBe(true)
  })
})

describe('filters (AC13.3)', () => {
  test('month= hand-count: the three December live rows, no trash, no Bob', async () => {
    const response = await exportAs(aliceCookie, { month: '2026-12' })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="transactions-2026-12.csv"',
    )
    const rows = dataLines(await exportBody(response))
    expect(rows).toHaveLength(3)
    expect(rows[0]).toBe(
      `2026-12-05,expense,${runCategories.groceries},1234.50,INR,"groceries, weekly",Weekly vegetables,,unknown,,no,spending`,
    )
    expect(rows[1]).toBe(
      `2026-12-10,expense,${runCategories.groceries},650.00,INR,,December plan,Netflix monthly,unknown,,no,spending`,
    )
    expect(rows[2]).toBe(
      `2026-12-20,expense,${runCategories.groceries},500.00,INR,,'=SUM(A1) from sheet,,unknown,,no,spending`,
    )
    expect(rows.join('\n')).not.toContain('deleted row')
    expect(rows.join('\n')).not.toContain('bob only')
  })

  test('from/to range: inclusive bounds, month filter absent', async () => {
    const response = await exportAs(aliceCookie, {
      from: '2026-12-01',
      to: '2026-12-31',
    })
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="transactions-2026-12-01_to_2026-12-31.csv"',
    )
    const rows = dataLines(await exportBody(response))
    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.slice(0, 10))).toEqual([
      '2026-12-05',
      '2026-12-10',
      '2026-12-20',
    ])
  })

  test('one-sided range: from alone exports everything from that day', async () => {
    const response = await exportAs(aliceCookie, { from: '2026-12-01' })
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="transactions-from-2026-12-01.csv"',
    )
    expect(dataLines(await exportBody(response))).toHaveLength(3)
  })

  test('q + kind combination is honored (and LIKE wildcards stay literal)', async () => {
    const response = await exportAs(aliceCookie, {
      q: 'vegetables',
      kind: 'expense',
    })
    const rows = dataLines(await exportBody(response))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('Weekly vegetables')

    const wildcard = await exportAs(aliceCookie, { q: '%' })
    expect(dataLines(await wildcard.text())).toHaveLength(0)
  })

  test('recurring=true exports only generated rows with their rule name', async () => {
    const response = await exportAs(aliceCookie, {
      month: '2026-12',
      recurring: 'true',
    })
    const rows = dataLines(await exportBody(response))
    expect(rows).toEqual([
      `2026-12-10,expense,${runCategories.groceries},650.00,INR,,December plan,Netflix monthly,unknown,,no,spending`,
    ])
  })

  test('a bad month is a 400 validation error, never a crash', async () => {
    const response = await exportAs(aliceCookie, { month: '2026-13' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'VALIDATION' })
  })
})

describe('isolation (AC13.3)', () => {
  test("user B's export has B's rows only; Alice's never appear", async () => {
    const response = await exportAs(bobCookie)
    expect(response.status).toBe(200)
    const rows = dataLines(await exportBody(response))
    expect(rows).toEqual([
      `2026-12-06,expense,${runCategories.bobFood},700.00,INR,,bob only,,unknown,,no,spending`,
    ])
  })

  test("Alice's export never contains Bob's rows", async () => {
    const body = await (await exportAs(aliceCookie)).text()
    expect(body).not.toContain('bob only')
    expect(body).not.toContain(runCategories.bobFood)
  })
})

describe("cell edge cases over Carol's 2027-03 fixture (writer + money)", () => {
  test('a zero-row export is EXACTLY BOM + header + one trailing CRLF', async () => {
    // q matches nothing → header-only file: the BOM must still open it and
    // the single header line must still end with CRLF (RFC 4180 §2.2).
    const response = await exportAs(carolCookie, { q: 'no-such-note' })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="transactions-all.csv"',
    )
    expect(await exportBody(response)).toBe(`\uFEFF${HEADER_LINE}\r\n`)
  })

  test('tab note, comma+quote rule title, comma tag and the parseAmount ceiling', async () => {
    const response = await exportAs(carolCookie, { month: '2027-03' })
    expect(response.status).toBe(200)
    const rows = dataLines(await exportBody(response))
    expect(rows).toEqual([
      // The parseAmount ceiling (₹9,99,99,99,99,999.99 = 999999999999999
      // paise) renders as exact plain decimal text — no float drift.
      `2027-03-01,expense,${carolCategoryName},9999999999999.99,INR,,'\tpaste from sheet,,unknown,,no,spending`,
      // A rule title with comma AND quotes is quoted with inner quotes
      // doubled; the tag column carries a comma inside ONE quoted cell.
      // A plain decimal amount needs no quoting.
      `2027-03-02,expense,${carolCategoryName},12.34,INR,"q1, 2026",comma content,"Gym, ""Pro"" plan",unknown,,no,spending`,
    ])
  })
})
