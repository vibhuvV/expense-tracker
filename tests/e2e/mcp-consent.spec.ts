import { createHash, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import { oauthClients } from '../../src/db/schema'
import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'
import { submitSignUp } from './sign-up'

test('a provider-signed OAuth URL reaches consent and returns the original state', async ({
  page,
  baseURL,
}, testInfo) => {
  const databaseUrl = testInfo.config.webServer?.env?.DATABASE_URL
  if (!databaseUrl || !baseURL)
    throw new Error('OAuth test requires the E2E preview')

  const pool = new pg.Pool({ connectionString: databaseUrl })
  const db = drizzle(pool)
  const clientId = randomUUID()
  const callback = new URL('/mcp-test-callback', baseURL)
  const email = `mcp-consent-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'

  try {
    await db.insert(oauthClients).values({
      id: clientId,
      clientId,
      name: 'MCP browser test',
      redirectUris: [callback.href],
      scopes: ['openid'],
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code'],
      responseTypes: ['code'],
      requirePKCE: true,
    })

    await page.goto('/signup')
    await page.getByLabel('Name').fill('MCP browser test')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await submitSignUp(page)
    const verification = await readMail(
      (item) => item.to === email && item.subject.startsWith('Verify'),
    )
    await page.goto(linkFrom(verification))
    await page.getByRole('link', { name: 'Sign in' }).click()
    await signIn(page, email, password)
    await expect(page).toHaveURL(/\/dashboard$/)

    const authorize = new URL('/api/auth/oauth2/authorize', baseURL)
    const verifier = randomUUID() + randomUUID()
    const state = '1e3'
    authorize.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callback.href,
      response_type: 'code',
      scope: 'openid',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state,
    }).toString()
    await page.route(`${callback.href}**`, (route) =>
      route.fulfill({ body: 'OAuth callback' }),
    )
    await page.goto(authorize.href)

    await expect(page).toHaveURL(/\/consent\?/)
    await expect(
      page.getByRole('heading', { name: 'Allow access to your account?' }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Allow', exact: true }).click()
    await expect(page).toHaveURL(/\/mcp-test-callback\?/)
    const result = new URL(page.url())
    expect(result.searchParams.has('code')).toBe(true)
    expect(result.searchParams.get('state')).toBe(state)
  } finally {
    try {
      await db.delete(oauthClients).where(eq(oauthClients.clientId, clientId))
    } finally {
      await pool.end()
    }
  }
})
