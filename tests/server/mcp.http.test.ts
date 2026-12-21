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
 * The isolation facts this suite proves (revocation and per-user rate
 * limits come with BE-2): the token's sub is the consenting user and its
 * aud is the MCP resource; discovery leaks no account data; a cookie alone
 * never authenticates a tool call. The harness seeds an oauth_consents row
 * per grant (the /mcp gate requires one — see grantToken).
 */
import { readFile, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  budgets,
  categories,
  paymentCards,
  oauthClientResources,
  mcpRateLimits,
  oauthClients,
  oauthConsents,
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
const ALL_SCOPES =
  'openid profile offline_access transactions:create transactions:read cards:read transactions:edit'
const READ_ONLY_SCOPES = 'openid profile offline_access transactions:read'
const CREATE_ONLY_SCOPES = 'openid profile offline_access transactions:create'
const NO_TRANSACTION_SCOPES = 'openid profile offline_access'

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
  baseUrl = ts().baseUrl,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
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
  baseUrl = ts().baseUrl,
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
    baseUrl,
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

/** Mints a token via authorize + code exchange (no consent row seeded). */
async function mintToken(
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

/** Full grant for one user: consent row (BE-2 gate) + minted token. */
async function grantToken(
  user: { userId: string; email: string; cookie: string },
  scope = ALL_SCOPES,
  resource = mcpResource(),
  baseUrl = ts().baseUrl,
): Promise<string> {
  await testDb
    .insert(oauthConsents)
    .values({
      id: crypto.randomUUID(),
      clientId: CLIENT_ID,
      userId: user.userId,
      scopes: scope.split(' '),
      resources: [resource],
    })
    .onConflictDoNothing()
  return mintToken(user, scope, resource, baseUrl)
}

/** Deletes the user's consent row — the Disconnect action's DB effect. */
async function revokeConsent(userId: string): Promise<void> {
  await testDb.delete(oauthConsents).where(eq(oauthConsents.userId, userId))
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

const WRITE_CALLS = [
  { name: 'add_transaction', arguments: VALID_CALL },
  { name: 'add_transactions_bulk', arguments: { transactions: [VALID_CALL] } },
]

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
  // Path-suffixed resource metadata (RFC 9728) + the scopes to request.
  expect(challenge).toContain(
    `resource_metadata="${ts().baseUrl}/.well-known/oauth-protected-resource/mcp"`,
  )
  expect(
    challenge
      .match(/scope="([^"]+)"/)?.[1]
      ?.split(' ')
      .sort(),
  ).toEqual([
    'cards:read',
    'transactions:create',
    'transactions:edit',
    'transactions:read',
  ])
  const body = (await response.json()) as {
    error?: { code?: number }
    result?: unknown
  }
  // The plugin's own challenge envelope, pinned exactly.
  expect(body.error?.code).toBe(-32000)
  expect(body.result).toBeUndefined()
})

test('both RFC 9728 metadata URLs serve the MCP resource and OAuth issuer', async () => {
  const baseUrl = ts().baseUrl
  const root = `${baseUrl}/.well-known/oauth-protected-resource`
  const unauthorized = await toolsList()
  expect(unauthorized.status).toBe(401)
  const advertised = unauthorized.headers
    .get('www-authenticate')
    ?.match(/resource_metadata="([^"]+)"/)?.[1]
  expect(advertised).toBe(`${root}/mcp`)

  for (const url of [root, `${root}/mcp`]) {
    const response = await fetch(url, { redirect: 'error' })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({
      resource: mcpResource(),
      authorization_servers: [`${baseUrl}/api/auth`],
    })
  }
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

test('discovery is open to any valid token; the WRITE call without transactions:create is 403 insufficient_scope', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(user, NO_TRANSACTION_SCOPES)

  // BE-2: no blanket requiredScopes — tools/list exposes no account data,
  // so any VALID token may discover the surface.
  const discovery = await toolsList(token)
  expect(discovery.status).toBe(200)

  // But calling the write tool raises the documented 403 step-up challenge
  // naming the scope the client must request.
  const response = await mcpRequest(
    'tools/call',
    { name: 'add_transaction', arguments: VALID_CALL },
    2,
    token,
  )
  expect(response.status).toBe(403)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const challenge = response.headers.get('www-authenticate') ?? ''
  expect(challenge).toContain('error="insufficient_scope"')
  expect(challenge).toContain('scope="transactions:create"')
  // The route's own step-up envelope, pinned exactly.
  const body = (await response.json()) as {
    error?: { code?: number }
    result?: unknown
  }
  expect(body.error?.code).toBe(-32000)
  expect(body.result).toBeUndefined()
  const rows = await testDb
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.userId, user.userId))
  expect(rows).toHaveLength(0)
})

test('a read-only token can call the reads but never the writes', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(user, READ_ONLY_SCOPES)

  const reads = await mcpRequest(
    'tools/call',
    { name: 'get_transactions', arguments: {} },
    2,
    token,
  )
  expect(reads.status).toBe(200)
  const readBody = (await reads.json()) as {
    result?: { isError?: boolean; structuredContent?: { items?: unknown[] } }
  }
  expect(readBody.result?.isError).toBeUndefined()
  expect(readBody.result?.structuredContent?.items).toEqual([])

  const dashboards = await mcpRequest(
    'tools/call',
    { name: 'get_dashboard_summary', arguments: {} },
    3,
    token,
  )
  expect(dashboards.status).toBe(200)
  const dashboardBody = (await dashboards.json()) as {
    result?: { isError?: boolean; structuredContent?: Record<string, unknown> }
  }
  expect(dashboardBody.result?.isError).toBeUndefined()
  expect(dashboardBody.result?.structuredContent?.month).toEqual(
    expect.any(String),
  )

  for (const [index, call] of WRITE_CALLS.entries()) {
    const write = await mcpRequest('tools/call', call, index + 4, token)
    expect(write.status).toBe(403)
    expect(write.headers.get('www-authenticate') ?? '').toContain(
      'scope="transactions:create"',
    )
    const writeBody = (await write.json()) as { error?: { code?: number } }
    expect(writeBody.error?.code).toBe(-32000)
  }
})

test('a create-only token can call the write (scope-wise) but never the reads', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(user, CREATE_ONLY_SCOPES)

  for (const name of ['get_transactions', 'get_dashboard_summary']) {
    const read = await mcpRequest(
      'tools/call',
      { name, arguments: {} },
      2,
      token,
    )
    expect(read.status).toBe(403)
    expect(read.headers.get('www-authenticate') ?? '').toContain(
      'scope="transactions:read"',
    )
    const readBody = (await read.json()) as { error?: { code?: number } }
    expect(readBody.error?.code).toBe(-32000)
  }
  // Scope-wise the write would pass — the WRITES-disabled release gate is
  // what answers here (200 + explicit error result), proving the scope did
  // not block it.
  const write = await mcpRequest(
    'tools/call',
    { name: 'add_transaction', arguments: VALID_CALL },
    3,
    token,
  )
  expect(write.status).toBe(200)
  const body = (await write.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> }
  }
  expect(body.result?.isError).toBe(true)
  expect(body.result?.content?.[0]?.text ?? '').toContain(
    'temporarily unavailable',
  )
})

test('payment corrections need explicit scopes and respect narrowed consent and disabled writes', async () => {
  const user = await createUserWithSession()
  await ensureStaticClient()
  const token = await grantToken(user)
  const cardCall = { name: 'list_payment_accounts', arguments: {} }
  const accounts = await mcpRequest('tools/call', cardCall, 2, token)
  expect(accounts.status).toBe(200)
  expect(await accounts.text()).toContain('Cash & Bank')

  const updateCall = {
    name: 'update_transaction_payment',
    arguments: {
      transactionId: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      expectedUpdatedAt: new Date().toISOString(),
      paymentMethod: 'cash_bank',
      confirmed: true,
    },
  }
  const blocked = await mcpRequest('tools/call', updateCall, 3, token)
  expect(blocked.status).toBe(200)
  expect(await blocked.text()).toContain(
    'Payment method editing is currently disabled',
  )

  await testDb
    .update(oauthConsents)
    .set({ scopes: READ_ONLY_SCOPES.split(' ') })
    .where(eq(oauthConsents.userId, user.userId))
  const narrowed = await mcpRequest('tools/call', updateCall, 4, token)
  expect(narrowed.status).toBe(403)
  expect(narrowed.headers.get('www-authenticate')).toContain(
    'scope="cards:read offline_access openid profile transactions:edit transactions:read"',
  )
  const denied = await mcpRequest('tools/call', cardCall, 5, token)
  expect(denied.status).toBe(403)
  const stillReadable = await mcpRequest(
    'tools/call',
    { name: 'get_transactions', arguments: {} },
    6,
    token,
  )
  expect(stillReadable.status).toBe(200)
})

test('a properly scoped token discovers all tools with the right write hints', async () => {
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
      tools?: Array<{
        name?: string
        description?: string
        inputSchema?: { properties?: Record<string, unknown> }
        _meta?: { securitySchemes?: unknown }
        annotations?: { readOnlyHint?: boolean }
      }>
    }
  }
  const tools = body.result?.tools ?? []
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    'add_transaction',
    'add_transactions_bulk',
    'apply_transaction_payment_repair',
    'get_dashboard_summary',
    'get_transactions',
    'list_payment_accounts',
    'preview_transaction_payment_repair',
    'update_transaction_payment',
    'update_transaction_payments_bulk',
  ])
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  for (const [name, tool] of byName) {
    const scopes = name?.startsWith('add_')
      ? ['transactions:create']
      : name?.startsWith('get_')
        ? ['transactions:read']
        : name === 'list_payment_accounts'
          ? ['cards:read']
          : ['transactions:edit', 'cards:read']
    expect(tool._meta?.securitySchemes, name).toEqual([
      { type: 'oauth2', scopes },
    ])
  }
  expect(byName.get('add_transaction')?.annotations?.readOnlyHint).toBe(false)
  expect(byName.get('add_transactions_bulk')?.annotations?.readOnlyHint).toBe(
    false,
  )
  expect(byName.get('get_transactions')?.annotations?.readOnlyHint).toBe(true)
  expect(byName.get('get_dashboard_summary')?.annotations?.readOnlyHint).toBe(
    true,
  )
  expect(byName.get('get_transactions')?.description ?? '').toContain(
    'nextCursor',
  )
  expect(byName.get('get_dashboard_summary')?.description ?? '').toContain(
    'YYYY-MM',
  )
  expect(
    byName.get('get_transactions')?.inputSchema?.properties,
  ).toHaveProperty('reportingClassification')
  for (const name of [
    'get_transactions',
    'get_dashboard_summary',
    'add_transaction',
    'add_transactions_bulk',
  ]) {
    expect(byName.get(name)?.description).toContain('investment')
  }
  // Discovery exposes the tool surface only — no account data, nobody
  // else's identity, no categories.
  expect(raw).not.toContain(userA.email)
  expect(raw).not.toContain(userB.email)
  expect(raw).not.toContain(userA.userId)
  expect(raw.toLowerCase()).not.toContain('groceries')
})

test.each(WRITE_CALLS)(
  '$name with writes disabled returns an explicit error and writes nothing',
  async (call) => {
    const user = await createUserWithSession()
    await ensureStaticClient()
    const token = await grantToken(user)
    const before = await testDb
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.userId, user.userId))
    expect(before).toHaveLength(0)

    const response = await mcpRequest('tools/call', call, 2, token)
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
  },
)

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
    result?: { isError?: boolean; content?: Array<{ text?: string }> }
  }
  // Unknown fields (including user ids) are invalid input for the tool:
  // exactly ONE envelope — the SDK's tools/call idiom converts input
  // validation failures into a tool-error RESULT (isError), never a
  // JSON-RPC error.
  expect(body.error).toBeUndefined()
  expect(body.result?.isError).toBe(true)
  const rows = await testDb
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.userId, user.userId))
  expect(rows).toHaveLength(0)
})

describe('MCP_WRITES_ENABLED=true (the real write path)', () => {
  beforeAll(async () => {
    enabledServer = await startTestServer({
      DATABASE_URL: PREVIEW_DB_URL,
      EMAIL_PROVIDER: 'file',
      MAIL_OUTBOX_FILE: OUTBOX,
      SIGNUPS_ENABLED: 'true',
      MCP_WRITES_ENABLED: 'true',
      CARD_ENTRY_ENABLED: 'true',
    })
  })

  beforeEach(async () => {
    if (!enabledServer) throw new Error('Writes-enabled preview is unavailable')
    await ensureStaticClient(enabledServer.baseUrl)
  })

  test('a scoped agent can assign a card to a saved expense through MCP', async () => {
    if (!enabledServer) throw new Error('Writes-enabled preview is unavailable')
    const baseUrl = enabledServer.baseUrl
    const user = await createUserWithSession(baseUrl)
    // Exercise the permissions a new client actually sees during linking.
    const discovery = await mcpRequest(
      'tools/list',
      {},
      1,
      undefined,
      undefined,
      baseUrl,
    )
    const requested = discovery.headers
      .get('www-authenticate')
      ?.match(/scope="([^"]+)"/)?.[1]
    if (!requested) throw new Error('Missing MCP scope challenge')
    const token = await grantToken(
      user,
      NO_TRANSACTION_SCOPES + ' ' + requested,
      mcpResource(baseUrl),
      baseUrl,
    )
    const seeded = await testDb
      .select()
      .from(categories)
      .where(eq(categories.userId, user.userId))
    const expense = seeded.find((entry) => entry.kind === 'expense')
    if (!expense) throw new Error('Seeded expense category unavailable')
    const cardId = crypto.randomUUID()
    const transactionId = crypto.randomUUID()
    const now = new Date()
    await testDb.insert(paymentCards).values({
      id: cardId,
      userId: user.userId,
      name: 'Everyday card',
      currency: 'INR',
      openingDate: '2026-06-01',
      openingAmountMinor: 0,
    })
    await testDb.insert(transactions).values({
      id: transactionId,
      userId: user.userId,
      categoryId: expense.id,
      kind: 'expense',
      amountMinor: 5000,
      currency: 'INR',
      date: '2026-06-13',
      updatedAt: now,
    })
    const update = await mcpRequest(
      'tools/call',
      {
        name: 'update_transaction_payment',
        arguments: {
          transactionId,
          expectedUpdatedAt: now.toISOString(),
          paymentMethod: 'card',
          cardId,
          requestId: crypto.randomUUID(),
          confirmed: true,
        },
      },
      2,
      token,
      undefined,
      baseUrl,
    )
    expect(update.status).toBe(200)
    expect(await update.json()).toMatchObject({
      result: {
        structuredContent: { id: transactionId, cardId, paymentMethod: 'card' },
      },
    })
    expect(
      await testDb
        .select()
        .from(transactions)
        .where(eq(transactions.id, transactionId)),
    ).toMatchObject([{ cardId, kind: 'expense', amountMinor: 5000 }])
  })

  test('tools/call add_transaction saves the entry exactly once over HTTP', async () => {
    if (!enabledServer) throw new Error('Writes-enabled preview is unavailable')
    const user = await createUserWithSession(enabledServer.baseUrl)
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
      result?: {
        isError?: boolean
        content?: Array<{ text?: string }>
        structuredContent?: { savedId?: string; duplicated?: boolean }
      }
    }
    // BE-2: the write path commits — a receipt with the saved id, flagged
    // fresh (not a replay), and the row really exists.
    expect(body.result?.isError).toBeUndefined()
    expect(body.result?.structuredContent?.savedId).toEqual(expect.any(String))
    expect(body.result?.structuredContent?.duplicated).toBe(false)
    expect(body.result?.content?.[0]?.text ?? '').toContain('Saved expense')
    const rows = await testDb
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.userId, user.userId))
    expect(rows).toHaveLength(1)

    // An instant retry over the SAME requestId replays the original receipt
    // and never writes a second row.
    const retry = await fetch(`${enabledServer.baseUrl}/mcp`, {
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
        id: 5,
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
    expect(retry.status).toBe(200)
    const retryBody = (await retry.json()) as {
      result?: {
        structuredContent?: { savedId?: string; duplicated?: boolean }
      }
    }
    expect(retryBody.result?.structuredContent?.duplicated).toBe(true)
    expect(retryBody.result?.structuredContent?.savedId).toBe(
      body.result?.structuredContent?.savedId,
    )
    const after = await testDb
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.userId, user.userId))
    expect(after).toHaveLength(1)
  })

  test('shows recorded SIP contributions and the same month in both summary formats', async () => {
    const baseUrl = enabledServer?.baseUrl
    if (!baseUrl) throw new Error('Writes-enabled preview is unavailable')
    const user = await createUserWithSession(baseUrl)
    await testDb
      .update(users)
      .set({ investmentReporting: true })
      .where(eq(users.id, user.userId))
    const token = await grantToken(
      user,
      ALL_SCOPES,
      mcpResource(baseUrl),
      baseUrl,
    )
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await mcpRequest(
        'tools/call',
        { name, arguments: args },
        1,
        token,
        undefined,
        baseUrl,
      )
      expect(res.status).toBe(200)
      return res.json() as Promise<{
        result: {
          content: Array<{ text: string }>
          structuredContent: Record<string, unknown>
        }
      }>
    }
    const saved = await call('add_transaction', {
      ...VALID_CALL,
      amount: '5000',
      category: 'Investments/SIP',
      date: '2026-05-31',
    })
    expect(saved.result.structuredContent).toMatchObject({
      reportingClassification: 'investment',
    })
    const { result } = await call('get_dashboard_summary', { month: '2026-05' })
    expect(result.structuredContent).toMatchObject({
      month: '2026-05',
      investments: [{ currency: 'INR', amountMinor: 500_000 }],
      // FIN-01: after opt-in the SIP left expenses, so savings are 0 and the
      // residual is 0 − 500,000.
      incomeAfterSpendingAndInvestments: [
        { currency: 'INR', amountMinor: -500_000 },
      ],
      cashFlow: [{ amountMinor: -500_000, complete: true }],
    })
    expect(result.content[0]?.text).toContain('Month 2026-05')
    expect(result.content[0]?.text).toContain('Monthly investments ₹5,000.00')
    // FIN-01: the text summary carries the residual with its definition.
    expect(result.content[0]?.text).toContain(
      'Income after spending and investments',
    )
    expect(result.content[0]?.text).toContain('(complete)')
  })

  test('a budget paid exactly to its limit reads at_limit, with its reason, in both summary formats (FIN-02)', async () => {
    const baseUrl = enabledServer?.baseUrl
    if (!baseUrl) throw new Error('Writes-enabled preview is unavailable')
    const user = await createUserWithSession(baseUrl)
    const token = await grantToken(
      user,
      ALL_SCOPES,
      mcpResource(baseUrl),
      baseUrl,
    )
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await mcpRequest(
        'tools/call',
        { name, arguments: args },
        1,
        token,
        undefined,
        baseUrl,
      )
      expect(res.status).toBe(200)
      return res.json() as Promise<{
        result: {
          content: Array<{ text: string }>
          structuredContent: Record<string, unknown>
        }
      }>
    }
    await call('add_transaction', {
      ...VALID_CALL,
      amount: '250',
      category: 'Groceries',
      date: '2026-05-31',
    })
    // The limit equals the spend. Budgets have no MCP write tool, and the
    // service only sets budgets from the current month on (AC8.3), so the
    // May row is seeded directly next to the transaction the tool recorded.
    const [groceries] = await testDb
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(
          eq(categories.userId, user.userId),
          eq(categories.name, 'Groceries'),
        ),
      )
    if (!groceries) throw new Error('the seeded Groceries category is missing')
    await testDb.insert(budgets).values({
      id: randomUUID(),
      userId: user.userId,
      categoryId: groceries.id,
      amountMinor: 25_000,
      currency: 'INR',
      effectiveFrom: '2026-05-01',
    })

    const { result } = await call('get_dashboard_summary', { month: '2026-05' })
    const reason = 'Fully used — ₹250.00 of ₹250.00. Anything more is over.'
    expect(result.structuredContent.budgets).toEqual([
      expect.objectContaining({
        category: 'Groceries',
        status: 'at_limit',
        remainingMinor: 0,
        reason,
        categoryIsFixed: false,
      }),
    ])
    expect(result.structuredContent.budgetCoverage).toEqual([
      {
        currency: 'INR',
        budgetedMinor: 25_000,
        unbudgetedMinor: 0,
        coveredPercent: 1,
      },
    ])
    // The text summary — what the model reads — says the same thing.
    const text = result.content[0]?.text ?? ''
    expect(text).toContain(
      `- Groceries: ₹250.00 of ₹250.00 (at_limit), ₹0.00 left. ${reason}`,
    )
    // A fully covered month ends at "budgeted" — no "₹0.00 with no budget".
    expect(text).toContain(
      "Budget coverage (INR): budgets cover 100% of this month's spending — ₹250.00 budgeted.",
    )
    expect(text).not.toContain('with no budget')
    expect(text).not.toContain('(over)')
  })

  test('one bulk tool call saves two entries and uses one rate-limit slot', async () => {
    const baseUrl = enabledServer?.baseUrl
    if (!baseUrl) throw new Error('Writes-enabled preview is unavailable')
    const user = await createUserWithSession(baseUrl)
    const token = await grantToken(
      user,
      CREATE_ONLY_SCOPES,
      mcpResource(baseUrl),
      baseUrl,
    )
    const response = await mcpRequest(
      'tools/call',
      {
        name: 'add_transactions_bulk',
        arguments: {
          transactions: [
            VALID_CALL,
            { ...VALID_CALL, amount: '2', requestId: crypto.randomUUID() },
          ],
        },
      },
      1,
      token,
      undefined,
      baseUrl,
    )
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      result?: {
        isError?: boolean
        structuredContent?: { receipts?: unknown[] }
      }
    }
    expect(body.result?.isError).toBeUndefined()
    expect(body.result?.structuredContent?.receipts).toEqual([
      expect.objectContaining({ amountMinor: 45050, duplicated: false }),
      expect.objectContaining({ amountMinor: 200, duplicated: false }),
    ])
    const [usage] = await testDb
      .select({ count: mcpRateLimits.count })
      .from(mcpRateLimits)
      .where(eq(mcpRateLimits.userId, user.userId))
    expect(usage?.count).toBe(1)
  })
})

describe('grant revocation and the tools/call rate limit (route gate)', () => {
  test('a revoked (deleted) consent cuts off a previously valid token immediately', async () => {
    const user = await createUserWithSession()
    await ensureStaticClient()
    const token = await grantToken(user)
    const before = await toolsList(token)
    expect(before.status).toBe(200)

    // The Disconnect action's DB effect: the consent row is gone.
    await revokeConsent(user.userId)

    const after = await toolsList(token)
    expect(after.status).toBe(401)
    const challenge = after.headers.get('www-authenticate') ?? ''
    expect(challenge).toContain('error="invalid_token"')
    expect(challenge).toContain('oauth-protected-resource/mcp')
    // And the write tool is equally dead — reads and writes alike.
    const write = await mcpRequest(
      'tools/call',
      { name: 'add_transaction', arguments: VALID_CALL },
      2,
      token,
    )
    expect(write.status).toBe(401)
  })

  test("another user's consent never satisfies the gate (per-user grants)", async () => {
    const userA = await createUserWithSession()
    const userB = await createUserWithSession()
    await ensureStaticClient()
    const tokenA = await grantToken(userA)
    // User B mints a token but NEVER consents — their token must NOT
    // inherit A's grant (grants are per user, never per client alone).
    const tokenB = await mintToken(userB, READ_ONLY_SCOPES)
    expect((await toolsList(tokenA)).status).toBe(200)
    const response = await toolsList(tokenB)
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate') ?? '').toContain(
      'invalid_token',
    )
  })

  test('the tools/call rate limit answers 429 with Retry-After after the budget', async () => {
    const user = await createUserWithSession()
    await ensureStaticClient()
    const token = await grantToken(user)
    let seen429 = false
    let retryAfter: string | null = null
    for (let index = 0; index < 31 && !seen429; index++) {
      const response = await mcpRequest(
        'tools/call',
        { name: 'get_dashboard_summary', arguments: {} },
        index + 1,
        token,
      )
      if (response.status === 429) {
        seen429 = true
        retryAfter = response.headers.get('retry-after')
        const body = (await response.json()) as {
          error?: { code?: number }
          result?: unknown
        }
        // The route's own rate-limit envelope, pinned exactly.
        expect(body.error?.code).toBe(-32000)
        expect(body.result).toBeUndefined()
      } else {
        expect(response.status).toBe(200)
      }
    }
    expect(seen429).toBe(true)
    expect(Number.parseInt(retryAfter ?? '', 10)).toBeGreaterThan(0)
    // Discovery stays exempt: the same token can still run tools/list.
    const discovery = await toolsList(token)
    expect(discovery.status).toBe(200)
  }, 60_000)
})
