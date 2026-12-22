import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'
import { submitSignUp } from './sign-up'

test('set a budget, see it track spending to its limit, then remove it (AC8.1/AC8.2)', async ({
  page,
}) => {
  const email = `budgets-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/signup')
  await page.getByLabel('Name').fill('Budgets E2E')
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
  await page.getByRole('link', { name: 'Budgets', exact: true }).click()
  await expect(page).toHaveURL('/budgets')

  // A fresh account: the helpful empty state, not an empty page.
  await expect(
    page.getByRole('heading', { name: /No budgets for/ }),
  ).toBeVisible()

  // Set one through the dialog — the amount stays a raw string in the
  // browser and the server's schema parses it.
  await page.getByRole('button', { name: 'Set budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Category' }).selectOption({
    label: 'Groceries',
  })
  await dialog.getByRole('textbox', { name: 'Monthly limit' }).fill('5000')
  await dialog.getByRole('button', { name: 'Save budget' }).click()
  await expect(dialog).toBeHidden()

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect(card).toBeVisible()
  await expect(card.getByText(/Spent ₹0\.00 of ₹5,000\.00/)).toBeVisible()
  await expect(card.getByText('₹5,000.00 left')).toBeVisible()
  await expect(card.getByText('OK', { exact: true })).toBeVisible()

  // Record one expense: the transactions invalidation reaches the budgets
  // read model, so the card's spend moves without a reload.
  await page.goto('/transactions')
  await expect(
    page.getByRole('button', { name: 'Add your first transaction' }),
  ).toBeVisible()
  await page.keyboard.press('n')
  const addDialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(addDialog).toBeVisible()
  await addDialog.getByRole('textbox', { name: 'Amount' }).fill('250')
  await addDialog
    .getByRole('combobox', { name: 'Category' })
    .selectOption({ label: 'Groceries' })
  await addDialog.getByRole('textbox', { name: 'Amount' }).press('Enter')
  await expect(addDialog).toBeHidden()

  await page.goto('/budgets')
  await expect(
    page.getByRole('article', { name: 'Groceries' }).getByText(/₹250\.00/),
  ).toBeVisible()

  // The dashboard's budget strip shows the same read model.
  await page.goto('/dashboard')
  const strip = page.getByRole('region', { name: /Budgets for/ })
  await expect(strip.getByText('Groceries')).toBeVisible()
  await expect(strip.getByText('₹250.00')).toBeVisible()
  await expect(
    strip.getByRole('progressbar', { name: 'Groceries: OK' }),
  ).toBeAttached()

  // Paid exactly to the limit (AC8.2 as amended by FIN-02): ₹4,750 more
  // lands the spend on the ₹5,000 budget — "At limit", never "Over".
  await page.goto('/transactions')
  // The ledger is no longer empty, so wait for it to render (and hydrate)
  // before opening quick-add through its floating button.
  const quickAdd = page.getByRole('button', {
    name: 'Add transaction (shortcut: N)',
  })
  await expect(quickAdd).toBeVisible()
  await quickAdd.click()
  const secondDialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(secondDialog).toBeVisible()
  await secondDialog.getByRole('textbox', { name: 'Amount' }).fill('4750')
  await secondDialog
    .getByRole('combobox', { name: 'Category' })
    .selectOption({ label: 'Groceries' })
  await secondDialog.getByRole('textbox', { name: 'Amount' }).press('Enter')
  await expect(secondDialog).toBeHidden()

  await page.goto('/budgets')
  const atLimit = page.getByRole('article', { name: 'Groceries' })
  await expect(atLimit.getByText('At limit', { exact: true })).toBeVisible()
  await expect(atLimit.getByText('Fully used — nothing over')).toBeVisible()
  await expect(atLimit.getByText('Over', { exact: true })).toHaveCount(0)
  await expect(
    atLimit.getByText(
      'Fully used — ₹5,000.00 of ₹5,000.00. Anything more is over.',
    ),
  ).toBeVisible()

  await page.goto('/dashboard')
  await expect(
    page
      .getByRole('region', { name: /Budgets for/ })
      .getByRole('progressbar', { name: 'Groceries: At limit' }),
  ).toBeAttached()

  // Remove through the confirm dialog: the budget disappears and — since
  // the category has spend this month — reappears in the unbudgeted list
  // (AC8.5) with a one-click set affordance.
  await page.goto('/budgets')
  await page.getByRole('button', { name: 'Remove Groceries budget' }).click()
  const removeDialog = page.getByRole('dialog', { name: 'Remove budget' })
  await expect(removeDialog).toBeVisible()
  await removeDialog.getByRole('button', { name: 'Remove budget' }).click()
  await expect(removeDialog).toBeHidden()
  await expect(
    page.getByText('Removed the budget for Groceries.'),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Unbudgeted spending' }),
  ).toBeVisible()
  await expect(
    page.getByRole('article', { name: 'Groceries' }).getByText(/₹5,000\.00/),
  ).toBeVisible()

  // No horizontal scroll at 375 px.
  const scrollWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  )
  expect(scrollWidth).toBeLessThanOrEqual(375)
})

test('set a carry-forward budget with an opening carry, move to the next month, see the carried allowance (AC8.7)', async ({
  page,
}) => {
  const email = `budgets-rollover-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/signup')
  await page.getByLabel('Name').fill('Budgets Rollover E2E')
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
  await page.getByRole('link', { name: 'Budgets', exact: true }).click()
  await expect(page).toHaveURL('/budgets')

  // Set a carry-forward budget with a small opening carry. Picking the
  // period moves "Applies from" to the next month on its own (D5) — the
  // server's fold then derives the allowance from the stored run.
  await page.getByRole('button', { name: 'Set budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Category' }).selectOption({
    label: 'Groceries',
  })
  await dialog.getByRole('radio', { name: /Carry forward/ }).click()
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('5000')
  await dialog.getByRole('textbox', { name: 'Opening carry-in' }).fill('1000')
  await dialog.getByRole('button', { name: 'Save budget' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('Budget saved for Groceries.')).toBeVisible()

  // Move the month forward (the URL carries ?month=YYYY-MM): the next
  // month's card shows the allowance's parts — ₹5,000 this month plus the
  // ₹1,000 opening carry, with the fold's ₹6,000 allowance.
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page).toHaveURL(/\/budgets\?month=\d{4}-\d{2}$/)
  const card = page.getByRole('article', { name: 'Groceries' })
  await expect(card).toBeVisible()
  await expect(
    card.getByText(/this month \+ .* carried in = .* allowance/),
  ).toBeVisible()
  await expect(card.getByText('₹6,000.00').first()).toBeVisible()
  await expect(card.getByText(/carries forward/)).toBeVisible()
  await expect(
    card.getByText(
      'Carried allowance is permission to spend, not money set aside.',
    ),
  ).toBeVisible()
})
