import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from '@playwright/test'

export async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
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

  const response = await submit()
  if (response.status() !== 429) return

  // Preview clients share Better Auth's rate-limit bucket. Honor its retry
  // window so the auth and category journeys can run against the same server.
  const seconds = Number(response.headers()['x-retry-after'])
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 10) {
    throw new Error(
      'Expected a sign-in rate-limit window of at most 10 seconds.',
    )
  }
  await delay((seconds + 0.25) * 1000)
  await submit()
}
