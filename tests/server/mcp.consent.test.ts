/**
 * The /consent trust boundary (docs/MCP_IMPLEMENTATION_PLAN.md step 2, FE-1
 * page + security review): `consentContextFor` in
 * src/features/mcp/server/functions.ts. The tests drive the REAL
 * signed-query path — a genuine signed authorize query built exactly the
 * way the provider signs it (signParams: query + exp + ba_iat, ba_param
 * naming every signed parameter, sig over the canonicalized form with the
 * provider's own secret from auth.$context) — and pin the fail-closed
 * contract: tampered signature, stripped ba_param, expired query and an
 * unknown client all resolve to `{ status: 'invalid' }`, never a form.
 *
 * Connection-substitution seam (ADR-0013 amendment): the hoisted vi.mock
 * stays the FIRST statement so src/server/auth's Better Auth instance (and
 * everything behind it) binds to this process's schema.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { makeSignature } from 'better-auth/crypto'
import { eq } from 'drizzle-orm'

import { db } from '../../src/db/client'
import { oauthClients } from '../../src/db/schema'
import { consentContextFor } from '../../src/features/mcp/server/functions'
import { auth, mcpResource } from '../../src/server/auth'
import { setupTestDb, truncateAll } from '../helpers/db'

const CLIENT_ID = 'mcp-consent-test-client'
const REDIRECT_URI = 'https://chatgpt.com/connector_platform_oauth/callback'

/** The canonicalization the provider signs and verifies (sorted key,value). */
function canonicalize(params: URLSearchParams): string {
  const canonical = new URLSearchParams()
  const entries = [...params.entries()].sort(
    ([keyA, valueA], [keyB, valueB]) => {
      if (keyA < keyB) return -1
      if (keyA > keyB) return 1
      if (valueA < valueB) return -1
      if (valueA > valueB) return 1
      return 0
    },
  )
  for (const [key, value] of entries) canonical.append(key, value)
  return canonical.toString()
}

/**
 * Signs an authorize query exactly the way the provider's signParams does:
 * + exp (epoch seconds), + ba_iat (issued ms), ba_param listing every
 * signed parameter name (including ba_param itself), sig over the
 * canonicalized form with the provider's secret.
 */
async function signAuthorizeQuery(
  overrides: Record<string, string> = {},
  issuedAt = Date.now(),
  ttlSeconds = 600,
): Promise<string> {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: 'openid offline_access transactions:create transactions:read',
    state: 'test-state',
    code_challenge: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    code_challenge_method: 'S256',
    resource: mcpResource,
    ...overrides,
  })
  const exp = Math.floor(issuedAt / 1000) + ttlSeconds
  params.set('exp', String(exp))
  params.set('ba_iat', String(issuedAt))
  params.delete('ba_param')
  const signedNames = [...new Set([...params.keys(), 'ba_param'])].sort()
  for (const name of signedNames) params.append('ba_param', name)
  const { secret } = await auth.$context
  const signature = await makeSignature(canonicalize(params).toString(), secret)
  params.set('sig', signature)
  return params.toString()
}

/** A real client row the lookup can find (the consent page's subject). */
async function seedClient(): Promise<void> {
  await db.insert(oauthClients).values({
    id: crypto.randomUUID(),
    clientId: CLIENT_ID,
    name: 'ChatGPT',
    uri: 'https://chatgpt.com',
    redirectUris: [REDIRECT_URI],
    tokenEndpointAuthMethod: 'none',
    requirePKCE: true,
  })
}

/** The DB-backed lookup shaped like the provider's public-client endpoint. */
function lookupClient(clientId: string) {
  return async () => {
    const [row] = await db
      .select({
        name: oauthClients.name,
        uri: oauthClients.uri,
        tos: oauthClients.tos,
        policy: oauthClients.policy,
      })
      .from(oauthClients)
      .where(eq(oauthClients.clientId, clientId))
    if (!row) throw new Error('client not found')
    return {
      client_name: row.name,
      client_uri: row.uri,
      tos_uri: row.tos,
      policy_uri: row.policy,
    }
  }
}

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  await seedClient()
})

describe('consentContextFor — the /consent trust boundary', () => {
  test('a genuinely signed authorize query resolves to the display fields', async () => {
    const query = await signAuthorizeQuery()
    const context = await consentContextFor(
      query,
      (await auth.$context).secret,
      lookupClient(CLIENT_ID),
    )
    expect(context.status).toBe('ok')
    if (context.status !== 'ok') return
    expect(context.request.clientId).toBe(CLIENT_ID)
    expect(context.request.clientName).toBe('ChatGPT')
    expect(context.request.clientUri).toBe('https://chatgpt.com')
    expect(context.request.redirectUri).toBe(REDIRECT_URI)
    expect(context.request.clientIdIsHttpsUrl).toBe(false)
    expect(context.request.scopes).toEqual([
      'openid',
      'offline_access',
      'transactions:create',
      'transactions:read',
    ])
  })

  test('a tampered query (any signed value changed after signing) is invalid', async () => {
    const query = await signAuthorizeQuery()
    const forged = query.replace(
      encodeURIComponent('transactions:read'),
      encodeURIComponent('transactions:admin'),
    )
    expect(forged).not.toBe(query)
    const context = await consentContextFor(
      forged,
      (await auth.$context).secret,
      lookupClient(CLIENT_ID),
    )
    expect(context).toEqual({ status: 'invalid' })
  })

  test('a forged signature is invalid', async () => {
    const query = await signAuthorizeQuery()
    // Flip the last character of the sig VALUE itself (parameter-named, so
    // the edit cannot miss).
    const params = new URLSearchParams(query)
    const sig = params.get('sig') ?? ''
    params.set('sig', sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A'))
    const forged = params.toString()
    expect(forged).not.toBe(query)
    const context = await consentContextFor(
      forged,
      (await auth.$context).secret,
      lookupClient(CLIENT_ID),
    )
    expect(context).toEqual({ status: 'invalid' })
  })

  test('stripping ba_param is invalid — the signed subset is unverifiable', async () => {
    const query = await signAuthorizeQuery()
    const stripped = query
      .split('&')
      .filter((pair) => !pair.startsWith('ba_param='))
      .join('&')
    expect(stripped).not.toContain('ba_param')
    const context = await consentContextFor(
      stripped,
      (await auth.$context).secret,
      lookupClient(CLIENT_ID),
    )
    expect(context).toEqual({ status: 'invalid' })
  })

  test('an expired query is invalid (exp in the past)', async () => {
    const query = await signAuthorizeQuery({}, Date.now() - 700_000)
    const context = await consentContextFor(
      query,
      (await auth.$context).secret,
      lookupClient(CLIENT_ID),
    )
    expect(context).toEqual({ status: 'invalid' })
  })

  test('a signature made with a DIFFERENT secret is invalid', async () => {
    const query = await signAuthorizeQuery()
    const context = await consentContextFor(
      query,
      'wrong-secret-at-least-32-characters-long!!',
      lookupClient(CLIENT_ID),
    )
    expect(context).toEqual({ status: 'invalid' })
  })

  test('an unknown client fails closed — never a consent form', async () => {
    const query = await signAuthorizeQuery({
      client_id: 'https://evil.example/client',
    })
    const context = await consentContextFor(
      query,
      (await auth.$context).secret,
      async () => {
        // The real handler's auth.api.getOAuthClientPublic throws 404 for an
        // unknown or disabled client; the boundary must swallow it.
        throw new Error('404 not_found')
      },
    )
    expect(context).toEqual({ status: 'invalid' })
  })
})
