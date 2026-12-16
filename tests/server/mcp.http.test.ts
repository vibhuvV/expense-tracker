/**
 * POST /mcp over the REAL HTTP stack (docs/MCP_IMPLEMENTATION_PLAN.md
 * steps 1-2): a production build served by `vite preview`
 * (tests/helpers/http.ts) with MCP_WRITES_ENABLED=false — the release-gate
 * posture. The preview is pinned into this process's schema, so the server's
 * Better Auth instance reads the SAME rows this test seeds and asserts on.
 *
 * Tokens are minted by driving the REAL authorize + token endpoints (task
 * brief option A): a static public OAuth client is seeded straight into
 * oauth_clients (CIMD cannot run on loopback — the Node metadata transport
 * refuses special-use addresses), the user signs in with the normal cookie
 * flow, and the code+PKCE exchange runs against /api/auth/oauth2/token with
 * an RFC 8707 resource parameter. The issued access token is exactly what
 * ChatGPT would present: a JWT audience-bound to the MCP resource, signed
 * with the plugin's own key. requireMcpAuth verifies it the same way it
 * would verify a real client's token.
 *
 * The isolation facts this suite proves (two-user grant tests come with
 * BE-2): the token's sub is the consenting user and its aud is the MCP
 * resource; discovery leaks no account data; a cookie alone never
 * authenticates a tool call.
 */
import { readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  oauthClientResources,
  oauthClients,
  oauthResources,
  transactions,
  users,
} from '../../src/db/schema'
import { env } from '../../src/lib/env'
import { pool, schemaName, setupTestDb, testDb } from '../helpers/db'
import { startTestServer, type TestServer } from '../helpers/http'

/** Outbox written by the preview's `file` mail provider (gitignored dir). */
const OUTBOX = join(
  fileURLToPath(new URL('../..', import.meta.url)),
  'test-results/mcp-http-mail-outbox.jsonl',
)

/** The preview server's database URL, pinned into this process's schema. */
const PREVIEW_DB_URL = (() => {
  const url = new URL(env.databaseUrl)
  url.pathname = '/expense_tracker_test'
  url.searchParams.set('options', `-c search_path=${schemaName},public`)
  return url.toString()
})()

const CLIENT_ID = 'mcp-http-test-static-client'
const REDIRECT_URI = 'http://127.0.0.1/loopback-callback'
const ALL_SCOPES = 'openid profile offline_access transactions:create'
const NO_WRITE_SCOPES = 'openid profile offline_access'

interface OutboxMail {
  to: string
  subject: string
  text: string
}

let server: TestServer | undefined
let enabledServer: TestServer | undefined

function ts(): TestServer {
  if (!server) throw new Error('Test server was not started by beforeAll')
  return server
}

/** The canonical MCP resource this preview serves (auth origin + /mcp). */
function mcpResource(baseUrl = ts().baseUrl): string {
  return `${baseUrl}/mcp`
}

function jsonPost(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${ts().baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

/** A conforming stateless 2026-07-28 request: version + method headers and
 * the per-request `_meta` envelope (protocol version + client capabilities). */
function mcpRequest(
  method: string,
  params: Record<string, unknown>,
  id: number,
  token?: string,
  cookie?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
  }
  // tools/call pre-dispatch validation also wants the target tool name.
  if (typeof params.name === 'string') headers['mcp-name'] = params.name
  if (token) headers.authorization = `Bearer ${token}`
  if (cookie) headers.cookie = cookie
  return jsonPost(
    '/mcp',
    {
      jsonrpc: '2.0',
      id,
      method,
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
        ...params,
      },
    },
    headers,
  )
}

/** A tools/list request with optional bearer/cookie. */
function toolsList(token?: string, cookie?: string): Promise<Response> {
  return mcpRequest('tools/list', {}, 1, token, cookie)
}

async function readOutbox(): Promise<OutboxMail[]> {
  try {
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
  throw new Error('No matching verification mail within 10 s')
}

function firstUrl(text: string): string {
  const url = /https?:\/\/\S+/.exec(text)?.[0]
  if (!url) throw new Error(`No link found in mail text: ${text.slice(0, 80)}`)
  return url
}

let emailSeq = 0

function uniqueEmail(): string {
  emailSeq += 1
  return `mcp-user-${Date.now()}-${emailSeq}@example.test`
}

function sessionCookieOf(response: Response): string | null {
  for (const header of response.headers.getSetCookie()) {
    if (header.includes('better-auth.session_token=')) {
      return header.split(';', 1)[0] ?? null
    }
  }
  return null
}

/** Creates a verified user and returns their id + a fresh session cookie. */
async function createUserWithSession(
  baseUrl = ts().baseUrl,
): Promise<{ userId: string; email: string; cookie: string }> {
  const email = uniqueEmail()
  const signUp = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({
      name: 'MCP User',
      email,
      password: 'correct horse battery',
    }),
  })
  expect(signUp.status).toBe(200)
  const mail = await waitForMail(
    (candidate) =>
      candidate.to === email && candidate.subject.includes('Verify'),
  )
  const verified = await fetch(firstUrl(mail.text), { redirect: 'manual' })
  expect(verified.status).toBe(302)
  const [row] = await testDb
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
  if (!row) throw new Error('seeded user row missing')
  const signIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ email, password: 'correct horse battery' }),
  })
  expect(signIn.status).toBe(200)
  const cookie = sessionCookieOf(signIn)
  if (!cookie) throw new Error('sign-in did not set a session cookie')
  return { userId: row.id, email, cookie }
}

/** The static public client the test drives through authorize+token. */
async function ensureStaticClient(baseUrl = ts().baseUrl): Promise<void> {
  await testDb.insert(oauthClients).values({
    id: crypto.randomUUID(),
    clientId: CLIENT_ID,
    clientSecret: null,
    disabled: false,
    skipConsent: true,
    scopes: ALL_SCOPES.split(' '),
    redirectUris: [REDIRECT_URI],
    tokenEndpointAuthMethod: 'none',
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    requirePKCE: true,
  })
  // The provider resolves the RFC 8707 resource from oauth_resources and
  // requires a client↔resource link (oauth_client_resources) before it
  // issues an audience-bound token. truncateAll wipes both between tests,
  // so this test owns the rows (on conflict: the plugin may have seeded
  // the resource already).
  await testDb
    .insert(oauthResources)
    .values({
      id: crypto.randomUUID(),
      identifier: mcpResource(baseUrl),
      name: 'Expense Tracker MCP',
    })
    .onConflictDoNothing({ target: oauthResources.identifier })
  await testDb
    .insert(oauthClientResources)
    .values({
      id: crypto.randomUUID(),
      clientId: CLIENT_ID,
      resourceId: mcpResource(baseUrl),
    })
    .onConflictDoNothing({
      target: [oauthClientResources.clientId, oauthClientResources.resourceId],
    })
}

/** PKCE S256 pair (RFC 7636 §4.1). */
function pkcePair(): { verifier: string; challenge: string } {
  const verifier =
    crypto.randomUUID().replaceAll('-', '') +
    crypto.randomUUID().replaceAll('-', '')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

async function authorizationCode(
  cookie: string,
  scope: string,
  resource: string,
  baseUrl = ts().baseUrl,
): Promise<string> {
  const { verifier, challenge } = pkcePair()
  const url = new URL(`${baseUrl}/api/auth/oauth2/authorize`)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', CLIENT_ID)
  url.searchParams.set('redirect_uri', REDIRECT_URI)
  url.searchParams.set('scope', scope)
  url.searchParams.set('state', 'test-state')
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('resource', resource)
  const response = await fetch(url, { redirect: 'manual', headers: { cookie } })
  // Better Auth answers authorize with either a 302 or a 200 JSON redirect
  // descriptor ({"redirect":true,"url":...}) depending on negotiation.
  const location =
    response.status === 302
      ? (response.headers.get('location') ?? '')
      : (((await response.json()) as { url?: string }).url ?? '')
  expect(response.status === 302 || response.status === 200).toBe(true)
  const parsed = new URL(location, baseUrl)
  expect(parsed.searchParams.get('error')).toBeNull()
  const code = parsed.searchParams.get('code')
  expect(code).toEqual(expect.any(String))
  return `${code} ${verifier}`
}

async function exchangeCode(
  codeAndVerifier: string,
  baseUrl = ts().baseUrl,
): Promise<string> {
  const [code, verifier] = codeAndVerifier.split(' ')
  const response = await fetch(`${baseUrl}/api/auth/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code ?? '',
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier ?? '',
    }),
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as {
    access_token: string
    token_type: string
  }
  expect(body.token_type.toLowerCase()).toBe('bearer')
  return body.access_token
}

/** Full grant for one user: authorize + token for the given scope/resource. */
async function grantToken(
  user: { userId: string; email: string; cookie: string },
  scope = ALL_SCOPES,
  resource = mcpResource(),
  baseUrl = ts().baseUrl,
): Promise<string> {
  const codeAndVerifier = await authorizationCode(
    user.cookie,
    scope,
    resource,
    baseUrl,
  )
  return exchangeCode(codeAndVerifier, baseUrl)
}

/** Decodes a JWT payload WITHOUT verification (test-side inspection only). */
function decodeJwtPayload(token: string): Record<string, unknown> {
  const [, payload] = token.split('.')
  return JSON.parse(
    Buffer.from(payload ?? '', 'base64url').toString('utf8'),
  ) as Record<string, unknown>
}

const VALID_CALL = {
  kind: 'expense',
  amount: '450.50',
  category: 'Groceries',
  date: 'yesterday',
  requestId: '4f8d6a72-3b17-4a92-9f2e-1c5d8b7a6e40',
}

beforeAll(async () => {
  await setupTestDb()
  await rm(OUTBOX, { force: true })
  server = await startTestServer({
    DATABASE_URL: PREVIEW_DB_URL,
    EMAIL_PROVIDER: 'file',
    MAIL_OUTBOX_FILE: OUTBOX,
    SIGNUPS_ENABLED: 'true',
    MCP_WRITES_ENABLED: 'false',
  })
})

afterAll(async () => {
  if (server) await server.close()
  if (enabledServer) await enabledServer.close()
})

beforeEach(async () => {
  await truncateExceptKeys()
})

/**
 * Empties every table in the process schema EXCEPT the jwt plugin's key
 * store (jwkss). Tests must stay isolated, but the signing keys are not
 * user data: truncating them would force a fresh key every test, and the
 * SDK's verifier refetches unknown kids at most once per 30 s cooldown —
 * a key truncated mid-suite would be unverifiable for up to 30 s (server
 * harness artifact, not a product path).
 */
async function truncateExceptKeys(): Promise<void> {
  await setupTestDb()
  const tables = await pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables
     WHERE schemaname = $1 AND tablename <> 'jwkss'
       AND tablename <> '__drizzle_migrations'`,
    [schemaName],
  )
  if (tables.rows.length === 0) return
  const list = tables.rows.map((row) => `"${row.tablename}"`).join(', ')
  await pool.query(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`)
}

test('unauthenticated POST /mcp is a 401 with the RFC 9728 challenge', async () => {
  const response = await toolsList()
  expect(response.status).toBe(401)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const challenge = response.headers.get('www-authenticate') ?? ''
  expect(challenge).toContain('Bearer')
  // Path-suffixed resource metadata (RFC 9728) + the scope to request.
  expect(challenge).toContain(
    `resource_metadata="${ts().baseUrl}/.well-known/oauth-protected-resource/mcp"`,
  )
  expect(challenge).toContain('scope="transactions:create"')
  const body = (await response.json()) as { error?: { code?: number } }
  expect(body.error?.code).toEqual(expect.any(Number))
})

test('a cookie alone never authenticates a tool call', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const response = await toolsList(undefined, user.cookie)
  expect(response.status).toBe(401)
  expect(response.headers.get('www-authenticate') ?? '').toContain('Bearer')
  // And it cannot call the tool either — the session cookie plays no part.
  const call = await mcpRequest(
    'tools/call',
    { name: 'add_transaction', arguments: VALID_CALL },
    2,
    undefined,
    user.cookie,
  )
  expect(call.status).toBe(401)
  const rows = await testDb
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.userId, user.userId))
  expect(rows).toHaveLength(0)
})

test('a token audience-bound to another resource is 401 invalid_token', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  // A second registered resource: the provider happily issues for it, so
  // this proves AUDIENCE BINDING, not an issuance failure.
  const otherResource = 'https://other.example/mcp'
  await testDb
    .insert(oauthResources)
    .values({
      id: crypto.randomUUID(),
      identifier: otherResource,
      name: 'Other MCP Resource',
    })
    .onConflictDoNothing({ target: oauthResources.identifier })
  await testDb
    .insert(oauthClientResources)
    .values({
      id: crypto.randomUUID(),
      clientId: CLIENT_ID,
      resourceId: otherResource,
    })
    .onConflictDoNothing({
      target: [oauthClientResources.clientId, oauthClientResources.resourceId],
    })
  const token = await grantToken(user, ALL_SCOPES, otherResource)
  const response = await toolsList(token)
  expect(response.status).toBe(401)
  const challenge = response.headers.get('www-authenticate') ?? ''
  expect(challenge).toContain('error="invalid_token"')
  expect(challenge).toContain('oauth-protected-resource/mcp')
})

test('a token without transactions:create is 403 insufficient_scope', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(user, NO_WRITE_SCOPES)
  const response = await toolsList(token)
  expect(response.status).toBe(403)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const challenge = response.headers.get('www-authenticate') ?? ''
  expect(challenge).toContain('error="insufficient_scope"')
  expect(challenge).toContain('scope="transactions:create"')
})

test('a properly scoped token discovers add_transaction with readOnlyHint false', async () => {
  const userA = await createUserWithSession()
  const userB = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(userA)

  // The token is audience-bound to the MCP resource and carries user A's
  // subject — no other user's identity rides on it.
  const claims = decodeJwtPayload(token)
  expect(claims.sub).toBe(userA.userId)
  const aud = Array.isArray(claims.aud)
    ? (claims.aud as string[])
    : [claims.aud as string]
  expect(aud).toContain(mcpResource())

  const response = await toolsList(token)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const raw = await response.text()
  const body = JSON.parse(raw) as {
    result?: {
      tools?: Array<{ name?: string; annotations?: { readOnlyHint?: boolean } }>
    }
  }
  const tools = body.result?.tools ?? []
  expect(tools).toHaveLength(1)
  expect(tools[0]?.name).toBe('add_transaction')
  expect(tools[0]?.annotations?.readOnlyHint).toBe(false)
  // Discovery exposes the tool surface only — no account data, nobody
  // else's identity, no categories.
  expect(raw).not.toContain(userA.email)
  expect(raw).not.toContain(userB.email)
  expect(raw).not.toContain(userA.userId)
  expect(raw.toLowerCase()).not.toContain('groceries')
})

test('tools/call with writes disabled returns an explicit error and writes nothing', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(user)
  const before = await testDb
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.userId, user.userId))
  expect(before).toHaveLength(0)

  const response = await mcpRequest(
    'tools/call',
    { name: 'add_transaction', arguments: VALID_CALL },
    2,
    token,
  )
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const body = (await response.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> }
  }
  // SDK v2 error semantics: HTTP 200, result.isError true, model-readable text.
  expect(body.result?.isError).toBe(true)
  expect(body.result?.content?.[0]?.text ?? '').toContain(
    'temporarily unavailable',
  )

  const after = await testDb
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.userId, user.userId))
  expect(after).toHaveLength(0)
})

test('a malformed tool call is rejected by the input schema without writing', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(user)
  const response = await mcpRequest(
    'tools/call',
    {
      name: 'add_transaction',
      arguments: { ...VALID_CALL, userId: 'someone-else' },
    },
    3,
    token,
  )
  expect(response.status).toBe(200)
  const body = (await response.json()) as {
    error?: { code?: number }
    result?: { isError?: boolean }
  }
  // Unknown fields (including user ids) are invalid input for the tool.
  expect(
    body.error?.code ?? (body.result?.isError === true ? 0 : undefined),
  ).toEqual(expect.any(Number))
  const rows = await testDb
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.userId, user.userId))
  expect(rows).toHaveLength(0)
})

describe('MCP_WRITES_ENABLED=true (the stub behind the gate)', () => {
  test('tools/call answers the not-yet-wired stub explicitly, still scoped', async () => {
    // A second preview on the same schema, with the gate open. Tokens are
    // issuer-bound: this flow signs in and grants against THIS server.
    enabledServer = await startTestServer({
      DATABASE_URL: PREVIEW_DB_URL,
      EMAIL_PROVIDER: 'file',
      MAIL_OUTBOX_FILE: OUTBOX,
      SIGNUPS_ENABLED: 'true',
      MCP_WRITES_ENABLED: 'true',
    })
    const user = await createUserWithSession(enabledServer.baseUrl)
    await ensureStaticClient(enabledServer.baseUrl)
    const token = await grantToken(
      user,
      ALL_SCOPES,
      mcpResource(enabledServer.baseUrl),
      enabledServer.baseUrl,
    )

    const response = await fetch(`${enabledServer.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': 'add_transaction',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
          name: 'add_transaction',
          arguments: VALID_CALL,
        },
      }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as {
      result?: { isError?: boolean; content?: Array<{ text?: string }> }
    }
    // BE-1's stub is explicit about not saving — never a silent success.
    expect(body.result?.isError).toBe(true)
    expect(body.result?.content?.[0]?.text ?? '').toContain('was not saved')
    const rows = await testDb
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.userId, user.userId))
    expect(rows).toHaveLength(0)
  })
})
