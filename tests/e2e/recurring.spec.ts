import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'

/**
 * Journey #3 (task 4.7): a rule starting today shows in the upcoming
 * calendar, posts its first transaction on the next page load, survives a
 * pause/resume without backfilling, and an existing transaction can be
 * turned into a rule through the "Make recurring" deep link (AC5.1, AC5.2,
 * AC5.5, AC5.9, AC6.2).
 */

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/** '2026-12-11' → '11 Dec 2026' — the app's own formatDay, as pure string
 * work on a date the SERVER gave us (the start-date input's default), so
 * the test never derives "today" from the machine clock. */
function formatDay(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${MONTHS_SHORT[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`
}

/**
 * Signs a fresh user up (honouring the shared per-IP rate-limit bucket the
 * parallel spec files share — see sign-in.ts), verifies the email via the
 * file outbox and signs in.
 */
async function signUpAndVerify(page: Page, suite: string) {
  test.setTimeout(120_000)
  const email = `${suite}-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/signup')
  await page.getByLabel('Name').fill('Recurring E2E')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)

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

  await expect(
    page.getByRole('heading', { name: 'Check your email to verify' }),
  ).toBeVisible()
  const mail = await readMail(
    (item) => item.to === email && item.subject.startsWith('Verify'),
  )
  await page.goto(linkFrom(mail))
  await expect(
    page.getByRole('heading', { name: 'Email verified' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Sign in' }).click()
  await signIn(page, email, password)
}

test('a rule starting today shows in upcoming and posts its first transaction', async ({
  page,
}) => {
  await signUpAndVerify(page, 'recurring')

  // AC5.1: create "Rent" through the dialog; the start date defaults to the
  // server's today, which we keep (the journey's anchor).
  await page.goto('/recurring')
  await expect(
    page.getByRole('heading', { name: 'No recurring rules yet' }),
  ).toBeVisible()
  await page
    .locator('header')
    .getByRole('button', { name: 'Create a rule' })
    .click()
  const ruleDialog = page.getByRole('dialog', { name: 'New recurring rule' })
  await expect(ruleDialog).toBeVisible()

  const todayIso = await ruleDialog.getByLabel('Start date').inputValue()
  expect(todayIso).not.toBe('')
  await expect(ruleDialog.getByRole('radio', { name: 'expense' })).toBeChecked()
  await ruleDialog.getByLabel('Title').fill('Rent')
  await ruleDialog.getByLabel('Amount').fill('15000')
  await ruleDialog.getByLabel('Category').selectOption({ label: 'Rent' })
  await ruleDialog.getByLabel('Frequency').selectOption({ label: 'Monthly' })
  await ruleDialog.getByRole('button', { name: 'Create rule' }).click()
  await expect(ruleDialog).toBeHidden()

  // AC5.8: the rule is active with next due TODAY and the yearly cost shown.
  await page.getByRole('tab', { name: 'Active' }).click()
  const card = page.getByRole('article', { name: 'Rent' })
  await expect(card).toBeVisible()
  await expect(card.getByText(formatDay(todayIso))).toBeVisible()
  // Monthly ₹15,000.00 → twelve postings in [today, today+1y).
  await expect(card.getByText('₹1,80,000.00')).toBeVisible()

  // AC6.2: the calendar's 30-day list carries the bill with "Posts today".
  await page.goto('/calendar')
  const bill = page.getByRole('button', { name: /Rent/ })
  await expect(bill).toBeVisible()
  await expect(bill).toContainText('Posts today')
  await expect(bill).toContainText('Today')

  // AC5.2: loading /transactions is the "next request" — creating the rule
  // cleared the run stamp, so the freshness hook posts today's occurrence.
  // It tops today's group, notes "from rule Rent" and wears the badge.
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  const posted = page.getByRole('button', { name: /from rule “Rent”/ })
  await expect(posted).toBeVisible()
  await expect(posted).toContainText('Recurring')
  await expect(posted).toContainText('₹15,000.00')

  // AC5.5: pausing stops the calendar; resuming brings the rule back
  // without backfilling the pause window — still exactly one posting.
  await page.goto('/recurring')
  await page.getByRole('tab', { name: 'Active' }).click()
  await page
    .getByRole('article', { name: 'Rent' })
    .getByRole('button', { name: 'Pause' })
    .click()
  await expect(page.getByRole('article', { name: 'Rent' })).toHaveCount(0)

  await page.goto('/calendar')
  await expect(
    page.getByRole('heading', { name: 'No upcoming bills' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /Rent/ })).toHaveCount(0)

  await page.goto('/recurring')
  await page.getByRole('tab', { name: 'Paused' }).click()
  const pausedCard = page.getByRole('article', { name: 'Rent' })
  await expect(pausedCard).toBeVisible()
  await pausedCard.getByRole('button', { name: 'Resume' }).click()
  await expect(page.getByRole('article', { name: 'Rent' })).toHaveCount(0)

  await page.getByRole('tab', { name: 'Active' }).click()
  const resumedCard = page.getByRole('article', { name: 'Rent' })
  await expect(resumedCard).toBeVisible()
  // The pause window was NOT backfilled: still exactly one posting.
  await expect(resumedCard.getByText('1 transaction')).toBeVisible()

  // The resumed rule is due today or later (badge either way — AC5.5).
  await page.goto('/calendar')
  const resumedBill = page.getByRole('button', { name: /Rent/ })
  await expect(resumedBill).toBeVisible()
  await expect(resumedBill).toContainText(/Posts today|In \d+ days/)

  await page.goto('/transactions')
  await expect(
    page.getByRole('button', { name: /from rule “Rent”/ }),
  ).toHaveCount(1)
})

test('Make recurring deep-links to a rule dialog prefilled from the transaction', async ({
  page,
}) => {
  await signUpAndVerify(page, 'recurring-draft')

  // A manual expense to convert: ₹2,500 in the seeded Rent category.
  await page.goto('/transactions')
  await page
    .getByRole('button', { name: 'Add transaction (shortcut: N)' })
    .click()
  const addDialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(addDialog).toBeVisible()
  await addDialog.getByLabel('Amount').fill('2500')
  await addDialog.getByLabel('Category').selectOption({ label: 'Rent' })
  await addDialog.getByRole('button', { name: 'Add transaction' }).click()
  await expect(addDialog).toBeHidden()

  const row = page.getByRole('button', { name: /₹2,500\.00/ })
  await expect(row).toBeVisible()
  await row.click()
  const detail = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(detail).toBeVisible()

  // AC5.9: "Make recurring" navigates to /recurring?draft=<id>, where the
  // dialog opens (from an effect — no user gesture) prefilled.
  await detail.getByRole('button', { name: 'Make recurring' }).click()
  await expect(page).toHaveURL(/\/recurring\?draft=/)
  const ruleDialog = page.getByRole('dialog', { name: 'New recurring rule' })
  await expect(ruleDialog).toBeVisible()
  await expect(ruleDialog.getByLabel('Amount')).toHaveValue('2500')
  const category = ruleDialog.getByLabel('Category')
  expect(
    await category.evaluate((element) =>
      element instanceof HTMLSelectElement
        ? element.selectedOptions[0]?.textContent
        : null,
    ),
  ).toBe('Rent')

  // Probe the noted Chromium quirk: native radios must still respond to
  // clicks in this effect-opened dialog (kind lives in dialog state).
  const income = ruleDialog.getByRole('radio', { name: 'income' })
  const expense = ruleDialog.getByRole('radio', { name: 'expense' })
  await expect(expense).toBeChecked()
  await income.click()
  await expect(income).toBeChecked()
  await expense.click()
  await expect(expense).toBeChecked()

  // Cancelling discards the draft and clears the deep link — no rule.
  await ruleDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(ruleDialog).toBeHidden()
  await expect(page).toHaveURL('/recurring')
  await expect(
    page.getByRole('heading', { name: 'No recurring rules yet' }),
  ).toBeVisible()
})
