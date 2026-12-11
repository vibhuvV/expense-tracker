/**
 * HTTP-level hardening tests over a real server (plan 0.5 "Tests required":
 * health route, security headers, CSRF rejection of a cross-site
 * server-function call). Plan risk #8 keeps services framework-free, so the
 * framework's wire behaviour is exercised against a production build served
 * by `vite preview` (tests/helpers/http.ts), not a test-runner mock.
 */
import { afterAll, beforeAll, expect, test } from 'vitest'

// Loads the developer's .env into process.env (BETTER_AUTH_SECRET et al)
// BEFORE the first `vite build`: the preview child inherits this environment,
// and src/lib/env.ts inside the child refuses to boot without the secret.
// Without this import, whether .env is loaded depends on which sibling file
// ran first in the shared fork (ADR-0013: no import-order fragility).
import '../../src/lib/env'

import { startTestServer, type TestServer } from '../helpers/http'

let server: TestServer | undefined

function testServer(): TestServer {
  if (!server) throw new Error('Test server was not started by beforeAll')
  return server
}

beforeAll(async () => {
  server = await startTestServer()
})

afterAll(async () => {
  // beforeAll may have failed before assigning; never mask its error here.
  if (server) await server.close()
})

test('GET /api/health returns 200 {"status":"ok"}', async () => {
  const response = await fetch(`${testServer().baseUrl}/api/health`)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: 'ok' })
})

test('GET / carries the security headers from src/start.ts', async () => {
  const response = await fetch(`${testServer().baseUrl}/`)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  for (const header of [
    'content-security-policy',
    'x-content-type-options',
    'referrer-policy',
    'x-frame-options',
  ]) {
    expect(response.headers.get(header), `header ${header}`).toBeTruthy()
  }
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('x-frame-options')).toBe('DENY')
})

test('a cross-site POST to the serverFn endpoint is rejected by CSRF (not 200)', async () => {
  const response = await fetch(`${testServer().baseUrl}/_serverFn/selftest`, {
    method: 'POST',
    headers: {
      // Forged Origin: another website calling our server function.
      origin: 'https://evil.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  })
  // createCsrfMiddleware's failure response (403 Forbidden), set before any
  // function resolution happens — the request must never reach the handler.
  expect(response.status).toBe(403)
  expect(await response.text()).toBe('Forbidden')
  // The rejection is a real middleware response: it still carries the global
  // security headers (src/start.ts applies them around CSRF) and sets no
  // session state.
  expect(response.headers.get('content-type')).toContain('text/plain')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(response.headers.get('set-cookie')).toBeNull()
})

test('the same POST with a same-origin Origin is not CSRF-rejected', async () => {
  const response = await fetch(`${testServer().baseUrl}/_serverFn/selftest`, {
    method: 'POST',
    headers: {
      origin: testServer().baseUrl,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  })
  // Contrasts with the cross-site case above: the middleware lets same-origin
  // requests through to the function pipeline. BACKLOG #23: the server-function
  // registry is empty in nitro production builds, so resolution itself fails
  // and the wire error surfaces as HTTP 200 + a JSON error body — assert the
  // BODY, not the status. What matters here is the CSRF dimension only: the
  // failure code must be a function-pipeline error, never a CSRF rejection.
  // The 401 boundary itself is proven by the schema-guard source check (the
  // middleware is attached) and the sessionMiddleware code, NOT yet over the
  // wire — once BACKLOG #23 is fixed this call becomes `code: "UNAUTHORIZED"`.
  const body = (await response.json()) as { code?: string; pong?: string }
  expect(body.code).toEqual(expect.any(String))
  expect(['FORBIDDEN', 'CSRF']).not.toContain(body.code)
  // The handler must not have executed either — no selftest echo in the body.
  expect(body.pong).toBeUndefined()
})
