import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from '@playwright/test'

const MAX_ATTEMPTS = 5

/**
 * Submits the sign-up form, honouring Better Auth's rate limit. The
 * parallel spec files share one per-IP bucket, so a 429 is an expected
 * outcome, not a failure: each retry waits out the reported window (the
 * general bucket is at most 10 seconds) before trying again.
 */
export async function submitSignUp(page: Page) {
  const submit = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (candidate) =>
          new URL(candidate.url()).pathname === '/api/auth/sign-up/email' &&
          candidate.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Create account' }).click(),
    ])
    return response
  }

  let response = await submit()
  for (let attempt = 1; response.status() === 429; attempt += 1) {
    if (attempt >= MAX_ATTEMPTS) {
      throw new Error('Sign-up stayed rate-limited after 5 attempts.')
    }
    const seconds = Number(response.headers()['x-retry-after'])
    if (!Number.isFinite(seconds) || seconds < 0) {
      await delay(10_250) // The general bucket window is 10 seconds.
    } else {
      await delay((seconds + 0.25) * 1000)
    }
    response = await submit()
  }
}
