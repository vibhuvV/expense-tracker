import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'

declare global {
  interface Window {
    __txE2eMarker?: string
  }
}

/**
 * Signs a fresh user up (honouring the shared per-IP rate-limit bucket the
 * parallel spec files share — see sign-in.ts), verifies the email via the
 * file outbox and lands on the transactions page (E2E #2's shared
 * prologue; the viewport is a phone).
 */
async function signUpVerifyAndOpenTransactions(page: Page) {
  test.setTimeout(120_000)
  const email = `transactions-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/signup')
  await page.getByLabel('Name').fill('Transactions E2E')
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
  await page.waitForURL('**/dashboard')

  await page.goto('/transactions')
  return email
}

test('quick-add, edit, trash and restore a transaction without a full reload', async ({
  page,
}) => {
  // Exercises the production wire path end to end (the validator's
  // double-parse bug is fixed — see BACKLOG #23 for the registry history).
  await signUpVerifyAndOpenTransactions(page)

  // AC3.7: the first-run empty state invites the first transaction (the
  // copy names the active kind filter; with no filter it is neutral).
  await expect(
    page.getByRole('button', { name: 'Add your first transaction' }),
  ).toBeVisible()
  // AC4.1: a floating button opens quick-add on mobile…
  const fab = page.getByRole('button', {
    name: 'Add transaction (shortcut: N)',
  })
  await expect(fab).toBeVisible()

  // …and the `n` key opens the same dialog from reading focus.
  await page.keyboard.press('n')
  const addDialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(addDialog).toBeVisible()
  // AC4.2: amount first; the date already defaults to the server's today.
  await expect(addDialog.getByLabel('Amount')).toBeFocused()
  await expect(addDialog.getByLabel('Date')).not.toHaveValue('')

  // A marker in the window must survive the save: no full reload (AC4.4).
  await page.evaluate(() => {
    window.__txE2eMarker = 'kept'
  })

  await addDialog.getByLabel('Amount').fill('250')
  await addDialog.getByLabel('Category').selectOption({ label: 'Groceries' })
  await addDialog.getByLabel('Amount').press('Enter')

  await expect(addDialog).toBeHidden()
  const groceriesRow = page.getByRole('button', { name: /Groceries/ })
  await expect(groceriesRow).toBeVisible()
  await expect(groceriesRow).toContainText('₹250.00')
  expect(await page.evaluate(() => window.__txE2eMarker)).toBe('kept')

  const spending = page.getByRole('region', { name: 'Recent spending' })
  await expect(spending).toContainText('₹250.00')
  await fab.click()
  const category = addDialog.getByRole('combobox', { name: 'Category' })
  await expect(category.locator('option:checked')).toHaveText('Groceries')
  const date = addDialog.getByLabel('Date')
  const today = await date.inputValue()
  await addDialog
    .getByRole('button', { name: 'Yesterday', exact: true })
    .click()
  await expect(date).not.toHaveValue(today)
  await addDialog.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(date).toHaveValue(today)
  await addDialog.getByLabel('Amount').fill('75')
  await addDialog.getByLabel('Amount').press('Enter')
  await expect(addDialog).toBeHidden()
  await expect(spending).toContainText('₹325.00')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(spending).toContainText('₹250.00')
  await expect(groceriesRow).toHaveCount(1)

  // AC3.5: opening the row shows the detail panel with its first revision.
  await groceriesRow.click()
  const detail = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(detail).toBeVisible()
  await expect(detail.getByText('Created')).toBeVisible()

  // AC3.3: edit the amount and the category.
  await detail.getByRole('button', { name: 'Edit' }).click()
  const editDialog = page.getByRole('dialog', { name: 'Edit transaction' })
  await expect(editDialog).toBeVisible()
  await expect(editDialog.getByLabel('Amount')).toHaveValue('250')
  await editDialog.getByLabel('Amount').fill('320.50')
  await editDialog
    .getByLabel('Category')
    .selectOption({ label: 'Food & Dining' })
  await editDialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(editDialog).toBeHidden()

  const updatedRow = page.getByRole('button', { name: /₹320\.50/ })
  await expect(updatedRow).toBeVisible()
  await expect(updatedRow).toContainText('Food & Dining')

  // AC3.4: soft delete moves the row to Trash.
  await updatedRow.click()
  await expect(
    page.getByRole('dialog', { name: 'Transaction details' }),
  ).toBeVisible()
  await page
    .getByRole('dialog', { name: 'Transaction details' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click()
  const confirm = page.getByRole('dialog', { name: 'Delete transaction' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Move to Trash' }).click()
  await expect(
    page.getByRole('dialog', { name: 'Transaction details' }),
  ).toBeHidden()
  await expect(page.getByRole('button', { name: /₹320\.50/ })).toHaveCount(0)

  // The deleted row waits in Trash and comes back with its history.
  await page.getByRole('link', { name: 'Trash' }).click()
  await expect(page).toHaveURL('/transactions/trash')
  const trashed = page.getByRole('article', { name: /₹320\.50/ })
  await expect(trashed).toBeVisible()
  await trashed.getByRole('button', { name: 'Restore this expense' }).click()
  await expect(trashed).toHaveCount(0)

  await page.getByRole('link', { name: '← Transactions' }).click()
  await expect(page).toHaveURL('/transactions')
  await expect(page.getByRole('button', { name: /₹320\.50/ })).toBeVisible()

  // AC3.5: the restored transaction still carries its full history.
  await page.getByRole('button', { name: /₹320\.50/ }).click()
  const restored = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(restored).toBeVisible()
  for (const action of ['Created', 'Edited', 'Moved to Trash', 'Restored']) {
    await expect(restored.getByText(action)).toBeVisible()
  }
})

test('card purchase, partial repayment and refund produce separate debt and cash flow', async ({
  page,
}) => {
  await signUpVerifyAndOpenTransactions(page)
  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Payment methods' }).click()
  await page.getByRole('button', { name: 'Add credit card' }).click()
  const setup = page.getByRole('dialog', { name: 'Add credit card' })
  await setup.getByLabel('Card name').fill('Everyday card')
  await setup.getByLabel('Opening amount owed in INR').fill('1200')
  await setup.getByRole('button', { name: 'Save card' }).click()
  const card = page.getByRole('article', { name: 'Everyday card' })
  await expect(card.getByText('₹1,200.00', { exact: true })).toBeVisible()

  await page.goto('/transactions')
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  const save = async () => {
    await dialog
      .getByRole('button', { name: 'Add transaction', exact: true })
      .click()
    await expect(dialog).toBeHidden()
  }
  const recordExpense = async (amount: string, refund = false) => {
    await page
      .getByRole('button', { name: 'Add transaction', exact: true })
      .click()
    await dialog.getByLabel('Amount', { exact: true }).fill(amount)
    await dialog.getByLabel('Category').selectOption({ label: 'Groceries' })
    await dialog
      .getByLabel('Payment method')
      .selectOption({ label: 'Everyday card' })
    if (refund) await dialog.getByLabel('Refund to this card').check()
    await save()
  }
  await recordExpense('300')
  await page.getByRole('button', { name: 'Pay card', exact: true }).click()
  await dialog.getByLabel('Amount', { exact: true }).fill('1000')
  await dialog
    .getByLabel('Card to pay')
    .selectOption({ label: 'Everyday card' })
  await save()
  await recordExpense('25', true)

  await page.goto('/dashboard')
  const cashFlow = page.getByRole('region', { name: 'Cash & Bank flow' })
  await expect(cashFlow.getByText('-₹1,000.00', { exact: true })).toBeVisible()
  await expect(page.getByText('₹275.00', { exact: true }).first()).toBeVisible()

  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Payment methods' }).click()
  await expect(card.getByText('₹475.00', { exact: true })).toBeVisible()
})
