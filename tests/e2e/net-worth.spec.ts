import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'
import { submitSignUp } from './sign-up'

test('add an account, save a balance, see the net (AC10.1/AC10.2/AC10.3)', async ({
  page,
}) => {
  const email = `networth-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/signup')
  await page.getByLabel('Name').fill('Net Worth E2E')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await submitSignUp(page)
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

  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('link', { name: 'Net worth', exact: true }).click()
  await expect(page).toHaveURL('/net-worth')

  // A fresh account: the helpful empty state, not an empty page.
  await expect(
    page.getByRole('heading', { name: 'No accounts yet' }),
  ).toBeVisible()

  // Add a cash account through the dialog.
  await page.getByRole('button', { name: 'New account' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New account' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Emergency fund')
  await dialog.getByRole('combobox', { name: 'Kind' }).selectOption({
    label: 'Cash',
  })
  await dialog.getByRole('button', { name: 'Create account' }).click()
  await expect(dialog).toBeHidden()

  const card = page.getByRole('article', { name: 'Emergency fund' })
  await expect(card).toBeVisible()
  await expect(card.getByText('No snapshot yet')).toBeVisible()

  // Save today's balance: the raw string travels to the server, which
  // parses it once (₹25,000.00 comes back exact, Indian grouping).
  await page.getByRole('button', { name: 'Update balances' }).click()
  await page
    .getByRole('textbox', { name: 'Balance — Emergency fund' })
    .fill('25000')
  await page.getByRole('button', { name: 'Save balances' }).click()
  await expect(page.getByText(/Balances saved as of/)).toBeVisible()
  await expect(card.getByText('₹25,000.00')).toBeVisible()

  // The net is the saved balance; the history and chart tables exist.
  const totals = page.getByRole('region', { name: 'Current net worth' })
  await expect(totals.getByText('₹25,000.00').first()).toBeVisible()
  await page.getByText('Monthly history').click()
  await expect(
    page.getByRole('table', { name: /Net worth history in INR/ }),
  ).toBeVisible()
  await expect(
    page.getByRole('table', { name: /Net worth over time/ }),
  ).toBeVisible()
})
