import { expect, test, type Page } from '@playwright/test'
import { setTimeout as delay } from 'node:timers/promises'

import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'

/**
 * Submits the sign-up form, honouring the shared per-IP rate-limit bucket
 * all parallel spec files share (see sign-in.ts): a 429 is an expected
 * outcome, not a failure — wait out the reported window and retry.
 */
async function submitSignUp(page: Page) {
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
    if (attempt >= 5) {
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

/**
 * End-to-end #1 (task 1.8): the full AC1 journey — sign up → open the
 * verification link from the FILE MAIL OUTBOX → verify → sign in (landing on
 * the pre-login target via ?redirect=) → sign out → request a password reset
 * → open the reset link → set a new password → sign in with it → the old
 * password fails with the one generic message (AC1.4/1.6).
 *
 * All selectors are role/label-based. The mail outbox is written
 * asynchronously by the preview server, so reads poll for up to ~10 s.
 */

test.describe('authentication journey', () => {
  // Stateful by design: single-use tokens and Better Auth's per-IP rate
  // windows (request-password-reset allows 3 per 60s) make a blind retry of
  // this journey unrunnable — a failed attempt is always investigated, not
  // replayed.
  test.describe.configure({ retries: 0 })

  const password = 'correct-horse-battery'
  const newPassword = 'staple-harmonic-anvil'
  const email = `e2e-${Date.now()}@example.test`

  test('sign up → verify → sign in → reset password', async ({ page }) => {
    // 1. A protected page redirects to /login carrying the original target
    //    (AC1.5) — the whole journey starts here so the ?redirect= round-trip
    //    is exercised on the first sign-in.
    await page.goto('/dashboard')
    await expect(page).toHaveURL(/\/login\?redirect=%2Fdashboard$/)
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    // 2. Sign up (AC1.1).
    await page.getByRole('link', { name: 'Create an account' }).click()
    await page.getByLabel('Name').fill('E2E User')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await submitSignUp(page)
    await expect(
      page.getByRole('heading', { name: 'Check your email to verify' }),
    ).toBeVisible()

    // 3. Open the verification link from the outbox → verified confirmation
    //    (AC1.3).
    const verificationLink = linkFrom(
      await readMail(
        (mail) => mail.to === email && mail.subject.startsWith('Verify'),
      ),
    )
    await page.goto(verificationLink)
    await expect(
      page.getByRole('heading', { name: 'Email verified' }),
    ).toBeVisible()

    // 4. Sign in → continue to the pre-login target (AC1.5).
    await page.getByRole('link', { name: 'Sign in' }).click()
    await signIn(page, email, password)
    await expect(page).toHaveURL(`/dashboard`)
    await expect(
      page.getByRole('navigation', { name: 'Primary' }),
    ).toBeVisible()

    // 5. Sign out through the account menu (avatar → popover → Sign out).
    await page.getByRole('button', { name: 'Account menu' }).click()
    await page
      .getByRole('menu', { name: 'Account' })
      .getByRole('menuitem', { name: 'Sign out' })
      .click()
    await expect(page).toHaveURL(/\/login$/)

    // 6. Request a reset — the generic confirmation must appear (AC1.6).
    await page.goto('/forgot-password')
    await page.getByLabel('Email').fill(email)
    // The specs run in parallel against one origin and share the auth
    // rate-limit bucket, so a 429 is an expected outcome: wait out the
    // window and retry, exactly like the sign-up and sign-in helpers.
    const requestReset = async () => {
      const [response] = await Promise.all([
        page.waitForResponse(
          (candidate) =>
            new URL(candidate.url()).pathname ===
              '/api/auth/request-password-reset' &&
            candidate.request().method() === 'POST',
        ),
        page.getByRole('button', { name: 'Send reset link' }).click(),
      ])
      return response
    }
    let resetResponse = await requestReset()
    for (let attempt = 1; resetResponse.status() === 429; attempt += 1) {
      if (attempt >= 5) {
        throw new Error('Reset link stayed rate-limited after 5 attempts.')
      }
      const seconds = Number(resetResponse.headers()['x-retry-after'])
      if (!Number.isFinite(seconds) || seconds < 0) {
        await delay(10_250)
      } else {
        await delay((seconds + 0.25) * 1000)
      }
      resetResponse = await requestReset()
    }
    await expect(
      page.getByText(
        'If that address has an account, a reset link is on its way.',
      ),
    ).toBeVisible()

    // 7. Open the reset link and set a new password.
    const resetLink = linkFrom(
      await readMail(
        (mail) => mail.to === email && mail.subject.startsWith('Reset'),
      ),
    )
    await page.goto(resetLink)
    await page.getByLabel('New password').fill(newPassword)
    await page.getByRole('button', { name: 'Set new password' }).click()
    await expect(page).toHaveURL(/\/login/)
    await expect(
      page.getByText('Password updated — sign in with your new password.'),
    ).toBeVisible()

    // 8. The new password works (and lands on the dashboard).
    await signIn(page, email, newPassword)
    await expect(page).toHaveURL(`/dashboard`)

    // 9. Sign out again via the account menu…
    await page.getByRole('button', { name: 'Account menu' }).click()
    await page
      .getByRole('menu', { name: 'Account' })
      .getByRole('menuitem', { name: 'Sign out' })
      .click()
    await expect(page).toHaveURL(/\/login$/)

    // 10. …because the old password no longer works — one generic message.
    await signIn(page, email, password)
    await expect(page.getByRole('alert')).toContainText("isn't right")
    await expect(page).toHaveURL(/\/login$/)
  })
})
