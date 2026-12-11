/**
 * POST /api/cron/recurring over HTTP (plan 4.3, task 4.7 "Tests required",
 * AC: "404 when CRON_SECRET is unset and 401 for a wrong secret").
 *
 * Like tests/server/http.test.ts this drives a REAL production build served
 * by `vite preview` (tests/helpers/http.ts). The harness varies env per
 * preview child (startTestServer's `env` overrides land in the spawned
 * process), so one server boots with a preset secret and a second with
 * CRON_SECRET forced empty — the unset case is deterministic even when the
 * developer's .env carries a secret.
 *
 * Both previews point at the PUBLIC schema of expense_tracker_test: the
 * mocked-client suites keep their per-process schemas, and the e2e suite
 * shares this database (playwright.config.ts) — so this suite seeds its own
 * two users with one active rule each, scopes every database assertion to
 * those ids, and never touches any other user's rows. The route itself
 * still materialises everyone: the summary assertions stay exact only
 * where the shared database allows (failures are zero; the second POST
 * creates zero).
 *
 * `now` cannot be injected over HTTP (the route computes today itself), so
 * the seeded rules anchor on YESTERDAY: their due dates stay due all day,
 * whichever instant the run lands on. The wall clock is read once, only to
 * place the fixtures — every assertion is on ISO strings and integers.
 */
import { env } from '../../src/lib/env' // FIRST: loads .env for the children

import { existsSync } from 'node:fs'
import { inArray, like } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import {
  categories,
  recurringRules,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import type * as appSchema from '../../src/db/schema'
import { todayIn } from '../../src/lib/dates'
import { startTestServer, type TestServer } from '../helpers/http'

const CRON_SECRET = 'cron-http-suite-secret-0123456789'
const SWEEP_EMAIL = 'cron-http-%@example.test'

/** Real today in the users' default zone — how the route itself computes it. */
const REAL_TODAY = todayIn('Asia/Kolkata', new Date())
const REAL_YESTERDAY = Temporal.PlainDate.from(REAL_TODAY)
  .subtract({ days: 1 })
  .toString()
/** The weekly rule's anchor (8 days back → two dues by today). */
const WEEKLY_ANCHOR = Temporal.PlainDate.from(REAL_TODAY)
  .subtract({ days: 8 })
  .toString()

/** The URL the preview children connect to: the TEST database (public schema). */
function previewDatabaseUrl(): string {
  if (env.testDatabaseUrl) return env.testDatabaseUrl
  const url = new URL(env.databaseUrl)
  url.pathname = '/expense_tracker_test'
  return url.toString()
}

let publicPool: pg.Pool | undefined
let publicDb: NodePgDatabase<typeof appSchema> | undefined
let secretServer: TestServer | undefined
let disabledServer: TestServer | undefined
let weeklyUserId: string
let monthlyUserId: string
let weeklyRuleId: string
let monthlyRuleId: string

/**
 * One user with one ACTIVE expense rule. The anchor is chosen so the counts
 * stay exact for the whole day, month boundaries included:
 * weekly anchored 8 days ago → due [anchor, anchor+7 = yesterday] (2 postings);
 * monthly anchored yesterday → due [yesterday] (1 posting).
 */
async function seedUserWithRule(
  frequency: 'weekly' | 'monthly',
): Promise<[userId: string, ruleId: string]> {
  const db = publicDb
  if (!db) throw new Error('test pool did not start')
  const anchor = frequency === 'weekly' ? WEEKLY_ANCHOR : REAL_YESTERDAY
  const userId = crypto.randomUUID()
  await db.insert(users).values({
    id: userId,
    name: `Cron ${frequency}`,
    email: `cron-http-${frequency}@example.test`,
    emailVerified: true,
  })
  const [category] = await db
    .insert(categories)
    .values({
      id: crypto.randomUUID(),
      userId,
      name: `Cron ${frequency}`,
      kind: 'expense',
      color: '#3b82f6',
      icon: 'tag',
    })
    .returning({ id: categories.id })
  if (!category) throw new Error('seed category insert returned no row')
  const [rule] = await db
    .insert(recurringRules)
    .values({
      id: crypto.randomUUID(),
      userId,
      kind: 'expense',
      title: `Cron ${frequency}`,
      amountMinor: 100_000,
      currency: 'INR',
      categoryId: category.id,
      frequency,
      startDate: anchor,
      generateFromDate: anchor,
      status: 'active',
    })
    .returning({ id: recurringRules.id })
  if (!rule) throw new Error('seed rule insert returned no row')
  return [userId, rule.id]
}

beforeAll(async () => {
  publicPool = new pg.Pool({ connectionString: previewDatabaseUrl(), max: 2 })
  const guard = await publicPool.query<{ db: string }>(
    'SELECT current_database() AS db',
  )
  if (guard.rows[0]?.db !== 'expense_tracker_test') {
    throw new Error(
      `The cron HTTP suite must run against expense_tracker_test, got "${guard.rows[0]?.db}".`,
    )
  }
  // Apply migrations into the schema the preview children read (public).
  if (existsSync('./drizzle/meta/_journal.json')) {
    await migrate(drizzle(publicPool), { migrationsFolder: './drizzle' })
  }
  publicDb = drizzle(publicPool, {
    schema: await import('../../src/db/schema'),
  })

  // A crashed previous run must not inflate usersProcessed.
  await publicDb.delete(users).where(like(users.email, SWEEP_EMAIL))
  ;[weeklyUserId, weeklyRuleId] = await seedUserWithRule('weekly')
  ;[monthlyUserId, monthlyRuleId] = await seedUserWithRule('monthly')

  secretServer = await startTestServer({
    CRON_SECRET,
    DATABASE_URL: previewDatabaseUrl(),
  })
  disabledServer = await startTestServer({
    CRON_SECRET: '', // empty means unset for src/lib/env.ts
    DATABASE_URL: previewDatabaseUrl(),
  })
})

afterAll(async () => {
  // beforeAll may have failed before assigning; never mask its error here.
  if (secretServer) await secretServer.close()
  if (disabledServer) await disabledServer.close()
  if (publicPool) {
    // Leave the shared public schema as it was (cascades to all owned rows).
    if (publicDb) {
      await publicDb.delete(users).where(like(users.email, SWEEP_EMAIL))
    }
    await publicPool.end()
  }
})

test('POST with no Authorization header is 401', async () => {
  const server = secretServer
  if (!server) throw new Error('preview server did not start')
  const response = await fetch(`${server.baseUrl}/api/cron/recurring`, {
    method: 'POST',
  })
  expect(response.status).toBe(401)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ error: 'Unauthorized' })
})

test('POST with a wrong bearer token is 401', async () => {
  const server = secretServer
  if (!server) throw new Error('preview server did not start')
  const response = await fetch(`${server.baseUrl}/api/cron/recurring`, {
    method: 'POST',
    headers: { authorization: `Bearer not-${CRON_SECRET}` },
  })
  expect(response.status).toBe(401)
  expect(await response.json()).toEqual({ error: 'Unauthorized' })
})

test('POST with a non-bearer Authorization header is 401', async () => {
  const server = secretServer
  if (!server) throw new Error('preview server did not start')
  const response = await fetch(`${server.baseUrl}/api/cron/recurring`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from('cron:hunter2').toString('base64')}`,
    },
  })
  expect(response.status).toBe(401)
  expect(await response.json()).toEqual({ error: 'Unauthorized' })
})

let firstUsersProcessed = 0

test('POST with the bearer secret runs the materialiser: a counts-only 200', async () => {
  const server = secretServer
  if (!server) throw new Error('preview server did not start')
  const response = await fetch(`${server.baseUrl}/api/cron/recurring`, {
    method: 'POST',
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const raw = await response.text()
  const summary = JSON.parse(raw) as Record<string, unknown>
  // The public schema of the test database is SHARED with the e2e suite
  // (playwright.config.ts points DATABASE_URL here), so other users with
  // active rules may legitimately be processed too: the exact per-user
  // counts are asserted in tests/server/recurring.server.test.ts on the
  // isolated service. Over HTTP the exact facts are: nobody failed, both
  // seeded users were processed, and at least their 3 postings were made.
  expect(summary.usersFailed).toBe(0)
  expect(summary.failedRules).toBe(0)
  expect(summary.usersProcessed).toBeGreaterThanOrEqual(2)
  expect(summary.transactionsCreated).toBeGreaterThanOrEqual(3)
  firstUsersProcessed = summary.usersProcessed as number
  // The summary carries COUNTS only — no emails, ids, titles or amounts.
  expect(Object.keys(summary).sort()).toEqual([
    'failedRules',
    'transactionsCreated',
    'usersFailed',
    'usersProcessed',
  ])
  expect(raw).not.toContain('@')
  expect(raw).not.toContain('cron-http')
  expect(raw).not.toContain('amount')

  // The run really posted, scoped to THIS suite's seeded users: the weekly
  // rule due [anchor, yesterday] and the monthly rule due [yesterday].
  const db = publicDb
  if (!db) throw new Error('test pool did not start')
  const txns = await db
    .select({
      userId: transactionsTable.userId,
      ruleId: transactionsTable.recurringRuleId,
      date: transactionsTable.date,
    })
    .from(transactionsTable)
    .where(inArray(transactionsTable.userId, [weeklyUserId, monthlyUserId]))
  expect(txns).toHaveLength(3)
  expect(
    txns
      .filter((txn) => txn.userId === weeklyUserId)
      .map((txn) => txn.date)
      .sort(),
  ).toEqual([WEEKLY_ANCHOR, REAL_YESTERDAY])
  expect(
    txns.filter((txn) => txn.userId === monthlyUserId).map((txn) => txn.date),
  ).toEqual([REAL_YESTERDAY])
  const ownerOfRule = new Map([
    [weeklyRuleId, weeklyUserId],
    [monthlyRuleId, monthlyUserId],
  ])
  for (const txn of txns) {
    expect(ownerOfRule.get(txn.ruleId ?? '')).toBe(txn.userId)
  }
})

test('a second cron POST the same day reports 0 created (day stamp)', async () => {
  const server = secretServer
  if (!server) throw new Error('preview server did not start')
  const response = await fetch(`${server.baseUrl}/api/cron/recurring`, {
    method: 'POST',
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  })
  expect(response.status).toBe(200)
  // The first POST stamped EVERY user it processed, so the second run
  // creates nothing — exact regardless of any shared-database neighbours.
  expect(await response.json()).toEqual({
    usersProcessed: firstUsersProcessed,
    usersFailed: 0,
    transactionsCreated: 0,
    failedRules: 0,
  })
})

describe('CRON_SECRET unset', () => {
  test('the route is 404 even for the correct secret', async () => {
    const server = disabledServer
    if (!server) throw new Error('preview server did not start')
    const response = await fetch(`${server.baseUrl}/api/cron/recurring`, {
      method: 'POST',
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    })
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'Not found' })
  })

  test('the route is 404 without a header too', async () => {
    const server = disabledServer
    if (!server) throw new Error('preview server did not start')
    const response = await fetch(`${server.baseUrl}/api/cron/recurring`, {
      method: 'POST',
    })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Not found' })
  })
})
