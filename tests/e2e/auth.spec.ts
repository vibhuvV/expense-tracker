import { readFileSync } from 'node:fs'

import { expect, test, type Page } from '@playwright/test'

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

const OUTBOX_FILE = 'test-results/e2e-mail-outbox.jsonl'
/** The webServer base (playwright.config.ts). A developer's .env can point
 * BETTER_AUTH_URL at the dev server, which would leak :3000 into mailed
 * links — so mailed links are rewritten to the base under test. */
const APP_ORIGIN = 'http://localhost:3100'

interface OutboxMail {
  to: string
  subject: string
  text: string
}

/** Polls the async file outbox until a matching mail shows up (~10 s max). */
async function readMail(
  matches: (mail: OutboxMail) => boolean,
): Promise<OutboxMail> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const lines = readFileSync(OUTBOX_FILE, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
      const mails = lines
        .map((line) => JSON.parse(line) as OutboxMail)
        .filter(matches)
      const last = mails.at(-1)
      if (last) return last
    } catch {
      // Not written yet — the mailer appends asynchronously.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`No matching mail appeared in ${OUTBOX_FILE} within 10s`)
}

/** First http(s) URL in the mail body, rewritten onto the base under test. */
function linkFrom(mail: OutboxMail): string {
  const raw = mail.text.match(/https?:\/\/\S+/)?.[0]
  if (!raw) throw new Error(`No link found in mail "${mail.subject}"`)
  const url = new URL(raw)
  url.protocol = 'http:'
  url.host = new URL(APP_ORIGIN).host
  return url.toString()
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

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
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Create account' }).click()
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

    // 5. Sign out through the user menu.
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)

    // 6. Request a reset — the generic confirmation must appear (AC1.6).
    await page.goto('/forgot-password')
    await page.getByLabel('Email').fill(email)
    await page.getByRole('button', { name: 'Send reset link' }).click()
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

    // 9. Sign out again…
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)

    // 10. …because the old password no longer works — one generic message.
    await signIn(page, email, password)
    await expect(page.getByRole('alert')).toContainText("isn't right")
    await expect(page).toHaveURL(/\/login$/)
  })
})
