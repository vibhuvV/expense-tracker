import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'

/**
 * Signs a fresh user up (sharing the per-IP rate-limit bucket with the
 * parallel specs — a 429 is expected and waited out), verifies the email
 * via the file outbox, and lands on the transactions page at a phone
 * viewport.
 */
async function signUpVerifyAndSignIn(page: Page) {
  test.setTimeout(120_000)
  const email = `dashboard-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/signup')
  await page.getByLabel('Name').fill('Dashboard E2E')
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
  // Let the post-login redirect finish before navigating to the ledger.
  await page.waitForURL('**/dashboard')

  await page.goto('/transactions')
}

/** Quick-adds one transaction through the dialog and waits for the row. */
async function quickAdd(
  page: Page,
  kind: 'expense' | 'income',
  amount: string,
  category: string,
) {
  await page.keyboard.press('n')
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel(kind === 'income' ? 'Income' : 'Expense').check()
  await dialog.getByLabel('Amount').fill(amount)
  await dialog.getByLabel('Category').selectOption({ label: category })
  await dialog.getByLabel('Amount').press('Enter')
  await expect(dialog).toBeHidden()
}

test('an empty month invites quick-add; recorded months fill KPIs, charts and navigation', async ({
  page,
}) => {
  await signUpVerifyAndSignIn(page)

  // AC7.6: the brand-new user's dashboard is a helpful empty state, not
  // four zero KPIs — and the pointer names the `n` quick-add shortcut.
  await page.goto('/dashboard')
  await expect(
    page.getByRole('heading', { name: /No transactions in/ }),
  ).toBeVisible()
  await expect(page.getByText(/press N anywhere/)).toBeVisible()

  // One expense and one income through the real quick-add dialog.
  await page.goto('/transactions')
  // Wait for hydration before the `n` hotkey can be heard.
  await expect(
    page.getByRole('button', { name: 'Add your first transaction' }),
  ).toBeVisible()
  await quickAdd(page, 'expense', '250', 'Groceries')
  await page.goto('/transactions?kind=income')
  await page.getByRole('button', { name: 'Add your first income' }).click()
  await quickAdd(page, 'income', '50000', 'Salary')

  // AC7.2: the KPI cards equal the sums of the recorded transactions,
  // per currency, with signed savings.
  await page.goto('/dashboard')
  await expect(page.getByText('₹50,000.00').first()).toBeVisible()
  await expect(page.getByText('₹250.00').first()).toBeVisible()
  await expect(page.getByText('+₹49,750.00')).toBeVisible()

  // Task 5.4: the trend chart's text-equivalent table exists (the chart
  // itself renders only after mount, inside the ClientOnly boundary).
  await expect(
    page.getByRole('table', {
      name: /Income, expenses and savings — last 12 months/,
    }),
  ).toBeAttached()

  // AC7.1: the month lives in the URL; previous/next move it and Today
  // clears it back to the default.
  await page.getByRole('button', { name: 'Previous month' }).click()
  await expect(page).toHaveURL(/\/dashboard\?month=\d{4}-\d{2}$/)
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)

  // Task 5.4: no horizontal scroll at 375 px; the tab bar stays put.
  const scrollWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  )
  expect(scrollWidth).toBeLessThanOrEqual(375)
  await expect(page.getByRole('navigation', { name: 'Mobile' })).toBeAttached()
})

test('review a SIP and open its monthly contribution from the dashboard', async ({
  page,
}) => {
  await signUpVerifyAndSignIn(page)
  await expect(
    page.getByRole('button', { name: 'Add your first transaction' }),
  ).toBeVisible()
  await quickAdd(page, 'expense', '5000', 'Investments/SIP')
  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Investments' }).click()
  await page.locator('summary').filter({ hasText: 'Investments/SIP' }).click()
  await expect(
    page.locator('details[open]').getByRole('checkbox'),
  ).toBeChecked()
  await page
    .getByRole('button', { name: 'Confirm and enable reporting' })
    .click()
  await expect(
    page.getByRole('button', { name: 'Turn off reporting' }),
  ).toBeVisible()
  await page.goto('/dashboard')
  await page.getByRole('button', { name: 'View investments' }).click()
  await expect(page).toHaveURL(/reportingClassification=investment/)
  await expect(page.getByText('Investments/SIP').first()).toBeVisible()

  // FIN-01: after opt-in the savings panel carries the residual figure —
  // the SIP left expenses (savings 0), so 0 − 5,000 contribution — with
  // its helper text.
  await page.goto('/dashboard')
  const kpis = page.getByRole('region', {
    name: "This month's key numbers",
  })
  await expect(
    kpis.getByRole('heading', { name: 'After spending and investments' }),
  ).toBeVisible()
  await expect(kpis.getByText('-₹5,000.00', { exact: true })).toBeVisible()
  await expect(page.getByText(/Income left after consumption/)).toBeVisible()

  // FIN-01: a card purchase, a repayment and a refund each count once.
  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Payment methods' }).click()
  await page.getByRole('button', { name: 'Add credit card' }).click()
  const setup = page.getByRole('dialog', { name: 'Add credit card' })
  await setup.getByLabel('Card name').fill('Everyday card')
  await setup.getByLabel('Opening amount owed in INR').fill('0')
  await setup.getByRole('button', { name: 'Save card' }).click()

  await page.goto('/transactions')
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  const save = async () => {
    await dialog
      .getByRole('button', { name: 'Add transaction', exact: true })
      .click()
    await expect(dialog).toBeHidden()
  }
  await page
    .getByRole('button', { name: 'Add transaction', exact: true })
    .click()
  await dialog.getByLabel('Amount', { exact: true }).fill('300')
  await dialog.getByLabel('Category').selectOption({ label: 'Groceries' })
  await dialog
    .getByLabel('Payment method')
    .selectOption({ label: 'Everyday card' })
  await save()
  await page.getByRole('button', { name: 'Pay card', exact: true }).click()
  await dialog.getByLabel('Amount', { exact: true }).fill('1000')
  await dialog
    .getByLabel('Card to pay')
    .selectOption({ label: 'Everyday card' })
  await save()
  await page
    .getByRole('button', { name: 'Add transaction', exact: true })
    .click()
  await dialog.getByLabel('Amount', { exact: true }).fill('25')
  await dialog.getByLabel('Category').selectOption({ label: 'Groceries' })
  await dialog
    .getByLabel('Payment method')
    .selectOption({ label: 'Everyday card' })
  await dialog.getByLabel('Refund to this card').check()
  await save()

  // 5,000 SIP + 300 purchase − 25 refund: each row counts exactly once —
  // the SIP as a contribution (investments), the card rows as consumption
  // (300 − 25), the residual absorbing both, and only the repayment moving
  // recorded cash.
  await page.goto('/dashboard')
  // ₹275 shows twice: the Expenses KPI and its "new" month-over-month badge.
  await expect(kpis.getByText('₹275.00', { exact: true }).first()).toBeVisible()
  await expect(kpis.getByText('₹5,000.00', { exact: true })).toBeVisible()
  await expect(kpis.getByText('-₹5,275.00', { exact: true })).toBeVisible()
  const cashFlow = page.getByRole('region', { name: 'Cash & Bank flow' })
  // Both the SIP (5,000) and the repayment (1,000) leave Cash & Bank.
  await expect(cashFlow.getByText('-₹6,000.00', { exact: true })).toBeVisible()
})
