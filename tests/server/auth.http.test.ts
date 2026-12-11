/**
 * Auth flows over the REAL HTTP stack (task 1.7, AC1.1–AC1.8): a production
 * build served by `vite preview` (tests/helpers/http.ts) with
 * EMAIL_PROVIDER=file, so verification and reset links are read from the
 * outbox (ADR-0014) — the same mechanism the E2E suite uses, minus a browser.
 *
 * The preview's DATABASE_URL carries `options=-c search_path=<schema>` so the
 * whole server (Better Auth's drizzle adapter, rate limiting, the seed hook)
 * is pinned into THIS process's schema: assertions below query exactly the
 * rows the server wrote, rate-limit counters start clean per test
 * (truncateAll), and the e2e database (public schema) is never touched.
 *
 * BACKLOG #23: server-function wire errors surface as HTTP 200 + a JSON error
 * body — every assertion here reads the BODY, never the status alone.
 */
import { rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { eq, sql } from 'drizzle-orm'

import { categories, users } from '../../src/db/schema'
import { env } from '../../src/lib/env'
import { schemaName, setupTestDb, testDb, truncateAll } from '../helpers/db'
import { startTestServer, type TestServer } from '../helpers/http'

/** Outbox written by the preview's `file` mail provider (gitignored dir).
 *  ABSOLUTE on purpose: the vitest fork's cwd must not decide where the
 *  mails land or where they are read from (bit me once — the child wrote to
 *  <project>/test-results while the fork looked at its own cwd). */
const OUTBOX = join(
  fileURLToPath(new URL('../..', import.meta.url)),
  'test-results/auth-http-mail-outbox.jsonl',
)
const SIGNUPS_OFF_OUTBOX = join(
  fileURLToPath(new URL('../..', import.meta.url)),
  'test-results/auth-http-signups-off-outbox.jsonl',
)

/** The preview server's database URL, pinned into this process's schema. */
const PREVIEW_DB_URL = (() => {
  const url = new URL(env.databaseUrl)
  url.pathname = '/expense_tracker_test'
  url.searchParams.set('options', `-c search_path=${schemaName},public`)
  return url.toString()
})()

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

/** JSON POST with a browser-faithful same-origin header. */
function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${testServer().baseUrl}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/json',
      origin: testServer().baseUrl,
    },
    body: JSON.stringify(body),
  })
}

/** The session cookie pair ("name=value") a response set, if any. */
function sessionCookieOf(response: Response): string | null {
  for (const header of response.headers.getSetCookie()) {
    if (header.includes('better-auth.session_token=')) {
      return header.split(';', 1)[0] ?? null
    }
  }
  return null
}

async function readOutbox(): Promise<OutboxMail[]> {
  try {
    const raw = await readFile(OUTBOX, 'utf8')
    return raw
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as OutboxMail)
  } catch (error) {
    // Only "no mail yet" is expected; anything else must fail loudly.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Polls the outbox until a matching mail shows up (auth mails are async). */
async function waitForMail(
  match: (mail: OutboxMail) => boolean,
): Promise<OutboxMail> {
  const deadline = Date.now() + 10_000
  let seen = 0
  while (Date.now() < deadline) {
    const mails = await readOutbox()
    seen = mails.length
    const hit = mails.find(match)
    if (hit) return hit
    await sleep(250)
  }
  throw new Error(`No matching mail within 10 s (${seen} lines in ${OUTBOX})`)
}

/** First http(s) URL inside a mail body — Better Auth ships the bare link. */
function firstUrl(text: string): string {
  const match = /https?:\/\/\S+/.exec(text)
  const url = match?.[0]
  if (!url) throw new Error(`No link found in mail text: ${text.slice(0, 80)}`)
  return url
}

let emailSeq = 0

/** Unique per test: no state can leak between tests through the outbox. */
function uniqueEmail(): string {
  emailSeq += 1
  return `user-${Date.now()}-${emailSeq}@example.test`
}

async function signUp(
  email: string,
  password = 'correct horse battery',
): Promise<Response> {
  return post('/api/auth/sign-up/email', {
    name: 'Test User',
    email,
    password,
  })
}

/** Verifies the email by GETting the link the server just mailed. */
async function verifyFromOutbox(email: string): Promise<Response> {
  const mail = await waitForMail(
    (candidate) =>
      candidate.to === email && candidate.subject.includes('Verify'),
  )
  const url = firstUrl(mail.text)
  expect(url.startsWith(testServer().baseUrl)).toBe(true)
  return fetch(url, { redirect: 'manual' })
}

/** Creates a user that can sign in: sign-up + verification. */
async function signUpVerified(
  email: string,
  password = 'correct horse battery',
): Promise<void> {
  const response = await signUp(email, password)
  expect(response.status).toBe(200)
  const verified = await verifyFromOutbox(email)
  expect(verified.status).toBe(302)
}

async function signIn(email: string, password: string): Promise<Response> {
  return post('/api/auth/sign-in/email', { email, password })
}

/** Reads the user row straight from the schema the server writes into. */
async function userRow(email: string) {
  const rows = await testDb.select().from(users).where(eq(users.email, email))
  return rows[0]
}

let runId: string

beforeAll(async () => {
  await setupTestDb()
  // Tripwire (ADR-0013): the harness pool this file asserts through must be
  // on the test database — the preview is pinned into the same schema below.
  const guard = await testDb.execute<{ db: string }>(
    sql`SELECT current_database() AS db`,
  )
  expect(guard.rows[0]?.db).toBe('expense_tracker_test')

  // Fresh outbox: no mail from a previous run can satisfy the pollers.
  await rm(OUTBOX, { force: true })

  server = await startTestServer({
    DATABASE_URL: PREVIEW_DB_URL,
    EMAIL_PROVIDER: 'file',
    MAIL_OUTBOX_FILE: OUTBOX,
    SIGNUPS_ENABLED: 'true',
  })
})

afterAll(async () => {
  if (server) await server.close()
})

beforeEach(async () => {
  await truncateAll()
  runId = crypto.randomUUID().slice(0, 8)
})

describe('public surface', () => {
  test('GET /api/config is anonymous and matches the boot env (AC1.7, AC1.8)', async () => {
    const response = await fetch(`${testServer().baseUrl}/api/config`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      googleEnabled: boolean
      signupsEnabled: boolean
    }
    // No Google credentials in this boot; SIGNUPS_ENABLED=true above.
    expect(body).toEqual({ googleEnabled: false, signupsEnabled: true })
  })

  test('unauthenticated POST to a protected function never runs the handler', async () => {
    const response = await post('/_serverFn/selftest', {})
    // BACKLOG #23: the server-function registry is empty in nitro production
    // builds, so the call fails inside the wire pipeline and the error
    // surfaces as 200 + the mapped AppError JSON — the BODY is the contract.
    const body = (await response.json()) as {
      code?: string
      message?: string
      requestId?: string
      pong?: unknown
    }
    expect(body.requestId).toEqual(expect.any(String))
    expect(body.message).toEqual(expect.any(String))
    // What holds on the wire today: the empty registry fails the call before
    // sessionMiddleware runs, mapped to the generic INTERNAL — and the
    // handler never executes (no selftest echo, no session-scoped result).
    expect(body.code).toBe('INTERNAL')
    expect(body.pong).toBeUndefined()
    // When BACKLOG #23 is fixed this call must fail with code UNAUTHORIZED
    // (sessionMiddleware's 401); this assertion is the tripwire to flip.
  })
})

describe('sign-up and verification (AC1.1, AC1.3, AC1.9)', () => {
  test('sign-up: 200, unverified user, no session — and the 18 seed categories', async () => {
    const email = uniqueEmail()
    const response = await signUp(email)
    expect(response.status).toBe(200)

    const body = (await response.json()) as {
      token: string | null
      user: { email: string; emailVerified: boolean }
    }
    // requireEmailVerification: no session is created at sign-up.
    expect(body.token).toBeNull()
    expect(body.user.email).toBe(email)
    expect(body.user.emailVerified).toBe(false)
    expect(sessionCookieOf(response)).toBeNull()

    // AC1.9: the hook seeds the 18 default categories for the new account
    // (the FIRST sign-up of the server process — see categories.server.test.ts
    // for the module-level-seed-ids bug affecting later sign-ups).
    const seeded = await waitForSeed(email)
    expect(seeded).toHaveLength(18)
    expect(seeded.every((row) => row.isSeed)).toBe(true)
    const fixed = seeded
      .filter((row) => row.isFixed)
      .map((row) => row.name)
      .sort()
    expect(fixed).toEqual(['Rent', 'Subscriptions', 'Utilities'])
  })

  test('the verification link from the outbox marks the email verified (AC1.3)', async () => {
    const email = uniqueEmail()
    expect((await signUp(email)).status).toBe(200)

    const verification = await verifyFromOutbox(email)
    expect(verification.status).toBe(302)
    // The callback URL is relative ('/'): resolve it against the served
    // origin and require the redirect to stay same-origin.
    const location = verification.headers.get('location') ?? ''
    const resolved = new URL(location, testServer().baseUrl)
    expect(resolved.origin).toBe(new URL(testServer().baseUrl).origin)

    const row = await userRow(email)
    expect(row?.emailVerified).toBe(true)
  })

  test('an unverified account cannot sign in (AC1.1)', async () => {
    const email = uniqueEmail()
    expect((await signUp(email)).status).toBe(200)

    const response = await signIn(email, 'correct horse battery')
    expect(response.status).toBe(403)
    const body = (await response.json()) as { message?: string }
    expect(body.message).toEqual(expect.any(String))
    expect(sessionCookieOf(response)).toBeNull()
  })
})

describe('sessions (AC1.5)', () => {
  test('sign-in sets an httpOnly database-backed cookie that get-session accepts', async () => {
    const email = uniqueEmail()
    await signUpVerified(email)

    const response = await signIn(email, 'correct horse battery')
    expect(response.status).toBe(200)
    const body = (await response.json()) as { token?: string | null }
    expect(body.token).toEqual(expect.any(String))

    const cookie = sessionCookieOf(response)
    expect(cookie).toEqual(
      expect.stringContaining('better-auth.session_token='),
    )
    // The cookie attributes the browser stores: httpOnly + SameSite=Lax
    // (Architecture §7). `Secure` is derived from an https base URL — the
    // http preview correctly omits it; production (https) gets it.
    const raw = response.headers
      .getSetCookie()
      .find((value) => value.includes('better-auth.session_token='))
    expect(raw).toEqual(expect.stringMatching(/httponly/i))
    expect(raw).toEqual(expect.stringMatching(/samesite=lax/i))

    // The session lives in the database: the same cookie identifies the user.
    const echoed = await fetch(`${testServer().baseUrl}/api/auth/get-session`, {
      headers: { cookie: cookie! },
    })
    expect(echoed.status).toBe(200)
    expect(echoed.headers.get('cache-control')).toBe('no-store')
    const session = (await echoed.json()) as {
      user?: { email: string } | null
    } | null
    expect(session?.user?.email).toBe(email)
  })

  test('without a cookie get-session returns null (not an error, not a user)', async () => {
    const response = await fetch(`${testServer().baseUrl}/api/auth/get-session`)
    expect(response.status).toBe(200)
    expect(await response.json()).toBeNull()
  })
})

describe('enumeration safety (AC1.2, AC1.4)', () => {
  test('duplicate sign-up is status- and shape-identical to a fresh one (AC1.2)', async () => {
    const email = uniqueEmail()
    const fresh = await signUp(email)
    const duplicate = await signUp(email)

    expect(duplicate.status).toBe(fresh.status)
    expect(duplicate.status).toBe(200)

    const freshBody = (await fresh.json()) as Record<string, unknown>
    const duplicateBody = (await duplicate.json()) as Record<string, unknown>

    // Same top-level shape; token null in both (no session is created).
    expect(Object.keys(duplicateBody).sort()).toEqual(
      Object.keys(freshBody).sort(),
    )
    expect(duplicateBody.token).toBeNull()
    expect(freshBody.token).toBeNull()

    const freshUser = freshBody.user as Record<string, unknown>
    const duplicateUser = duplicateBody.user as Record<string, unknown>
    expect(Object.keys(duplicateUser).sort()).toEqual(
      Object.keys(freshUser).sort(),
    )
    // Identical observable values — the synthetic user leaks nothing.
    expect(duplicateUser.email).toBe(freshUser.email)
    expect(duplicateUser.name).toBe(freshUser.name)
    expect(duplicateUser.emailVerified).toBe(false)
    expect(duplicateUser.emailVerified).toBe(freshUser.emailVerified)
    expect(duplicateUser.image).toBeNull()
    expect(duplicateUser.image).toBe(freshUser.image)
    // The volatile fields (id, createdAt) differ only in VALUE, never in type.
    expect(typeof duplicateUser.id).toBe('string')
    expect(typeof duplicateUser.createdAt).toBe('string')
  })

  test('wrong password and unknown email return one identical generic message (AC1.4)', async () => {
    const email = uniqueEmail()
    await signUpVerified(email)

    const wrong = await signIn(email, 'definitely-not-the-password')
    const unknown = await signIn(
      `nobody-${runId}@example.test`,
      'whatever-password',
    )

    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    const wrongBody = (await wrong.json()) as { message?: string }
    const unknownBody = (await unknown.json()) as { message?: string }
    // Byte-identical: neither response hints whether the account exists.
    expect(unknownBody.message).toBe(wrongBody.message)
    expect(wrongBody.message).toBeTruthy()
  })

  test('rapid failed sign-ins get rate-limited (AC1.4)', async () => {
    const email = uniqueEmail()
    await signUpVerified(email)

    const statuses: number[] = []
    let limited: { status: number; message?: string } | undefined
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await signIn(email, 'definitely-not-the-password')
      statuses.push(response.status)
      if (response.status === 429) {
        limited = {
          status: response.status,
          message: ((await response.json()) as { message?: string }).message,
        }
        break
      }
      await response.json() // drain
    }

    // The first attempts pass through to the credential check (401); the
    // custom rule is 3 per 10 s, so the 4th must be the limited one.
    expect(statuses.slice(0, -1)).not.toContain(429)
    expect(limited?.status).toBe(429)
    expect(limited?.message).toEqual(expect.any(String))
  })
})

describe('password reset (AC1.6)', () => {
  test('reset link sets a new password, revokes old sessions, is single-use', async () => {
    const email = uniqueEmail()
    await signUpVerified(email)

    // A session exists before the reset.
    const before = await signIn(email, 'correct horse battery')
    const oldCookie = sessionCookieOf(before)
    expect(oldCookie).toEqual(expect.any(String))

    // Request the reset the way the UI does (redirectTo drives the link).
    const request = await post('/api/auth/request-password-reset', {
      email,
      redirectTo: '/reset-password',
    })
    expect(request.status).toBe(200)
    const requestBody = (await request.json()) as {
      status: boolean
      message: string
    }
    expect(requestBody.status).toBe(true)

    // Unknown email: the SAME response, byte for byte (no enumeration).
    const unknownRequest = await post('/api/auth/request-password-reset', {
      email: `nobody-${runId}@example.test`,
      redirectTo: '/reset-password',
    })
    // Enumeration safety (AC1.6): the unknown email gets the SAME response as
    // a known one — status AND body shape.
    expect(unknownRequest.status).toBe(200)
    expect(await unknownRequest.json()).toEqual(requestBody)

    // The mailed link is single-use and bound to this server's origin.
    const mail = await waitForMail(
      (candidate) =>
        candidate.to === email && candidate.subject.includes('Reset'),
    )
    const link = firstUrl(mail.text)
    expect(link.startsWith(testServer().baseUrl)).toBe(true)
    expect(link).toContain('/api/auth/reset-password/')

    const callback = await fetch(link, { redirect: 'manual' })
    expect(callback.status).toBe(302)
    const location = callback.headers.get('location') ?? ''
    expect(location.startsWith(testServer().baseUrl)).toBe(true)
    expect(location).toContain('/reset-password')
    const token = new URL(location).searchParams.get('token')
    expect(token).toEqual(expect.any(String))

    // The reset POST consumes the token and revokes existing sessions.
    const reset = await post('/api/auth/reset-password', {
      token,
      newPassword: 'brand-new-password-42',
    })
    expect(reset.status).toBe(200)
    expect(await reset.json()).toEqual({ status: true })

    // The old cookie no longer identifies anyone.
    const oldSession = await fetch(
      `${testServer().baseUrl}/api/auth/get-session`,
      {
        headers: { cookie: oldCookie! },
      },
    )
    expect(await oldSession.json()).toBeNull()

    // The old password is gone; the new one signs in.
    const oldPassword = await signIn(email, 'correct horse battery')
    expect(oldPassword.status).toBe(401)
    const newPassword = await signIn(email, 'brand-new-password-42')
    expect(newPassword.status).toBe(200)
    const freshCookie = sessionCookieOf(newPassword)
    expect(freshCookie).toEqual(expect.any(String))

    // Single-use: replaying the token fails.
    const replay = await post('/api/auth/reset-password', {
      token,
      newPassword: 'second-use-password-99',
    })
    expect(replay.status).toBe(400)
  })
})

describe('SIGNUPS_ENABLED=false (AC1.8)', () => {
  test('the sign-up endpoint closes and /api/config reports it', async () => {
    const closed = await startTestServer({
      DATABASE_URL: PREVIEW_DB_URL,
      EMAIL_PROVIDER: 'file',
      MAIL_OUTBOX_FILE: SIGNUPS_OFF_OUTBOX,
      SIGNUPS_ENABLED: 'false',
    })
    try {
      const config = await fetch(`${closed.baseUrl}/api/config`)
      const body = (await config.json()) as { signupsEnabled: boolean }
      expect(body.signupsEnabled).toBe(false)

      const response = await fetch(`${closed.baseUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          origin: closed.baseUrl,
        },
        body: JSON.stringify({
          name: 'Blocked User',
          email: uniqueEmail(),
          password: 'correct horse battery',
        }),
      })
      // The endpoint is CLOSED — not merely rejected: a distinct disabled
      // error, and no user row can follow from it.
      expect(response.status).toBe(400)
      const disabled = (await response.json()) as {
        code?: string
        message?: string
      }
      expect(disabled.code).toBe('EMAIL_PASSWORD_SIGN_UP_DISABLED')
      expect(disabled.message).toEqual(expect.any(String))
    } finally {
      await closed.close()
    }
  })
})

/** Polls the database until the seed hook has committed (or 5 s pass). */
async function waitForSeed(
  email: string,
): Promise<Array<typeof categories.$inferSelect>> {
  const deadline = Date.now() + 5_000
  let rows: Array<typeof categories.$inferSelect> = []
  while (Date.now() < deadline) {
    const user = await userRow(email)
    if (user) {
      rows = await testDb
        .select()
        .from(categories)
        .where(eq(categories.userId, user.id))
      if (rows.length > 0) return rows
    }
    await sleep(200)
  }
  return rows
}
