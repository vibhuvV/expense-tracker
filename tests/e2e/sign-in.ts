import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from '@playwright/test'

const MAX_ATTEMPTS = 4

/**
 * Signs in, honouring Better Auth's rate limit. The preview specs run in
 * parallel against one origin and share a single per-IP bucket, so a 429 is
 * an expected outcome, not a failure: each retry waits out the reported
 * window (the credential buckets are at most 10 seconds) before trying
 * again.
 */
export async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email)
  // `exact` keeps the new show/hide toggle ("Show password") out of the match.
  await page.getByLabel('Password', { exact: true }).fill(password)

  const submit = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (candidate) =>
          new URL(candidate.url()).pathname === '/api/auth/sign-in/email' &&
          candidate.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Sign in' }).click(),
    ])
    return response
  }

  let response = await submit()
  for (let attempt = 1; response.status() === 429; attempt += 1) {
    if (attempt >= MAX_ATTEMPTS) {
      throw new Error('Sign-in stayed rate-limited after 4 attempts.')
    }
    const seconds = Number(response.headers()['x-retry-after'])
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 10) {
      throw new Error(
        'Expected a sign-in rate-limit window of at most 10 seconds.',
      )
    }
    await delay((seconds + 0.25) * 1000)
    response = await submit()
  }
}
