import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

import { linkFrom, readMail } from './mail'
import { signIn } from './sign-in'
import { submitSignUp } from './sign-up'

/** Populate the main screens through the UI and exercise both themes at
 * phone and desktop widths. Screenshots use only synthetic test records. */
async function quickAdd(
  page: Page,
  kind: 'expense' | 'income',
  amount: string,
  category: string,
) {
  await page
    .getByRole('button', { name: 'Add transaction (shortcut: N)' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel(kind === 'income' ? 'Income' : 'Expense').check()
  await dialog.getByRole('textbox', { name: 'Amount' }).fill(amount)
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOption({ label: category })
  if (category === 'Entertainment') {
    await dialog.getByRole('textbox', { name: 'Notes' }).fill('Movie tickets')
    await dialog
      .getByRole('combobox', { name: 'Tags' })
      .fill('weekend, friends')
  }
  await dialog.getByRole('button', { name: 'Add transaction' }).click()
  await expect(dialog).toBeHidden()
}

async function checkUndo(page: Page, theme: 'light' | 'dark') {
  await page.mouse.move(0, 0)
  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  await expect(undo).toBeVisible()
  await setTheme(page, theme)
  await expect(page.locator('html')).toHaveAttribute(
    'data-theme',
    'expense-' + theme,
  )
  await expect(undo).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const colors = await undo.evaluate((button) => {
    const style = getComputedStyle(button)
    const parent = getComputedStyle(button.parentElement!)
    return [
      style.color,
      style.backgroundColor,
      parent.backgroundColor,
      parent.color,
    ]
  })
  // The unhovered button reverses the toast's foreground and background.
  expect(colors[0]).toBe(colors[2])
  expect(colors[1]).toBe(colors[3])
  expect(colors[0]).not.toBe(colors[1])
  await page.screenshot({ path: '/tmp/phase6-shots/undo-' + theme + '.png' })
}

async function checkDashboardLayout(page: Page) {
  await expect(
    page.getByRole('region', { name: "This month's key numbers" }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Savings rate' }),
  ).toBeVisible()
  const summary = page.getByRole('region', { name: "This month's key numbers" })
  const totals = summary.locator('span.tabular-nums.block')
  await expect(totals.filter({ hasText: '₹12,34,56,789.12' })).toBeVisible()
  for (const amount of await totals.all()) {
    const fits = await amount.evaluate((element) => {
      const text = document.createRange()
      text.selectNodeContents(element)
      return (
        text.getClientRects().length === 1 &&
        element.scrollWidth <= element.clientWidth
      )
    })
    expect(fits).toBe(true)
  }
  await checkWidth(page)
}

async function checkWidth(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth))
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.getByRole('button', { name: /Theme: .*\. Change theme\./ }).click()
  await page.getByRole('menuitemradio', { name: theme }).click()
}

test('visual: account screens at phone and desktop widths in both themes', async ({
  page,
}) => {
  test.setTimeout(180_000)
  const email = `visual-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'

  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/login')
  await page.getByRole('heading', { name: 'Sign in' }).waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.screenshot({
    path: '/tmp/phase6-shots/login-mobile.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.screenshot({
    path: '/tmp/phase6-shots/login-desktop.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/signup')
  await page.getByLabel('Name').fill('Visual E2E')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await submitSignUp(page)
  const mail = await readMail(
    (item) => item.to === email && item.subject.startsWith('Verify'),
  )
  await page.goto(linkFrom(mail))
  await page.getByRole('link', { name: 'Sign in' }).click()
  await signIn(page, email, password)

  // Money to look at: one salary, two grocery expenses (4,250 of 5,000
  // budgeted = 85 % → warning), one unbudgeted eating-out expense.
  await page.goto('/transactions')
  await expect(
    page.getByRole('button', { name: 'Add your first transaction' }),
  ).toBeVisible()
  await quickAdd(page, 'income', '123456789.12', 'Salary')
  await quickAdd(page, 'expense', '250', 'Groceries')
  await quickAdd(page, 'expense', '4000', 'Groceries')
  await checkUndo(page, 'dark')
  await quickAdd(page, 'expense', '850', 'Entertainment')
  await checkUndo(page, 'light')

  await expect(
    page.getByRole('region', { name: 'Recent spending' }),
  ).toContainText('₹5,100.00')
  await expect(
    page.getByRole('button', { name: 'Undo', exact: true }),
  ).toBeHidden({ timeout: 12000 })
  await expect(
    page.getByRole('button', { name: /Entertainment/ }),
  ).toContainText('Movie tickets')
  await checkWidth(page)
  await page.screenshot({ path: '/tmp/phase6-shots/transactions-mobile.png' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.screenshot({ path: '/tmp/phase6-shots/transactions-desktop.png' })
  await page.getByRole('button', { name: /Entertainment/ }).click()
  const details = page.getByRole('dialog', { name: 'Transaction details' })
  await expect(details.getByText('Created')).toBeVisible()
  await page.screenshot({ path: '/tmp/phase6-shots/history-desktop.png' })
  await page.setViewportSize({ width: 375, height: 812 })
  await details.getByText('Created').scrollIntoViewIfNeeded()
  await page.screenshot({ path: '/tmp/phase6-shots/history-mobile.png' })
  await details.getByRole('button', { name: 'Close dialog' }).first().hover()
  await expect(details.getByRole('tooltip')).toHaveText('Close dialog')
  await expect(details.getByRole('tooltip')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: '/tmp/phase6-shots/close-tooltip.png' })
  await page.mouse.move(0, 0)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 375, height: 812 })

  // Budgets: Groceries 5,000 (→ warning) and Transport 1,200 (→ ok, no spend).
  await page.goto('/budgets')
  await page.getByRole('button', { name: 'Set budget' }).first().click()
  let dialog = page.getByRole('dialog', { name: 'Set budget' })
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOption({ label: 'Groceries' })
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('5000')
  await dialog.getByRole('button', { name: 'Save budget' }).click()
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Set budget' }).first().click()
  dialog = page.getByRole('dialog', { name: 'Set budget' })
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOption({ label: 'Transport' })
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('1200')
  await dialog.getByRole('button', { name: 'Save budget' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('article', { name: 'Transport' })).toBeVisible()

  const budgetsMobile = page.getByRole('article', { name: 'Groceries' })
  await expect(budgetsMobile).toBeVisible()
  await page.screenshot({
    path: '/tmp/phase6-shots/budgets-mobile-light.png',
    fullPage: true,
  })

  // Dialog open (mobile, light).
  await page.getByRole('button', { name: 'Set budget' }).first().click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: '/tmp/phase6-shots/budget-dialog-mobile.png' })
  await page.keyboard.press('Escape')

  // Desktop, light.
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.screenshot({
    path: '/tmp/phase6-shots/budgets-desktop-light.png',
    fullPage: true,
  })
  await setTheme(page, 'dark')
  await page.screenshot({
    path: '/tmp/phase6-shots/budgets-desktop-dark.png',
    fullPage: true,
  })

  // Goals: one with a target date (required monthly saving) and one without.
  await page.goto('/goals')
  await page.getByRole('button', { name: 'New goal' }).click()
  dialog = page.getByRole('dialog', { name: 'New goal' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Japan trip')
  await dialog.getByRole('textbox', { name: 'Target amount' }).fill('150000')
  await dialog.getByRole('textbox', { name: 'Target date (optional)' }).click()
  const calendar = page.getByRole('dialog', { name: /Choose a date/ })
  for (let i = 0; i < 6; i += 1) {
    await calendar.getByRole('button', { name: 'Go to the Next Month' }).click()
  }
  await calendar.getByRole('button', { name: '2027-06-15' }).click()
  await dialog.getByRole('button', { name: 'Create goal' }).click()
  await expect(dialog).toBeHidden()

  await page.getByRole('button', { name: 'New goal' }).click()
  dialog = page.getByRole('dialog', { name: 'New goal' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Emergency fund')
  await dialog.getByRole('textbox', { name: 'Target amount' }).fill('300000')
  await dialog.getByRole('button', { name: 'Create goal' }).click()
  await expect(dialog).toBeHidden()

  // Add funds to the dated goal so the bar has progress.
  const japan = page.getByRole('article', { name: 'Japan trip' })
  await japan.getByRole('button', { name: 'Add funds to Japan trip' }).click()
  dialog = page.getByRole('dialog', { name: 'Add funds to Japan trip' })
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('25000')
  await dialog.getByRole('button', { name: 'Add funds' }).click()
  await expect(dialog).toBeHidden()
  // Match the visible "Saved …" line: the closed entry dialog also holds a
  // ₹25,000.00 preview inside this article's subtree, so an unscoped amount
  // match resolves to the hidden one first.
  await expect(
    japan.getByText(/Saved ₹25,000\.00 of ₹1,50,000\.00/),
  ).toBeVisible()

  await page.screenshot({
    path: '/tmp/phase6-shots/goals-desktop-dark.png',
    fullPage: true,
  })
  await setTheme(page, 'light')
  await page.screenshot({
    path: '/tmp/phase6-shots/goals-desktop-light.png',
    fullPage: true,
  })

  // Mobile goals (light) with the entry dialog open.
  await page.setViewportSize({ width: 375, height: 812 })
  const fund = page.getByRole('article', { name: 'Emergency fund' })
  await fund
    .getByRole('button', { name: 'Add funds to Emergency fund' })
    .click()
  await page.waitForTimeout(300)
  await page.screenshot({
    path: '/tmp/phase6-shots/goal-entry-dialog-mobile.png',
  })
  await page.keyboard.press('Escape')
  await checkWidth(page)
  await page.screenshot({
    path: '/tmp/phase6-shots/goals-mobile-light.png',
    fullPage: true,
  })

  // Dashboard with the strip + goals widget (desktop light, mobile dark).
  await page.goto('/dashboard')
  await page.setViewportSize({ width: 1280, height: 800 })
  await checkDashboardLayout(page)
  await page.waitForTimeout(500)
  await page.screenshot({
    path: '/tmp/phase6-shots/dashboard-desktop-light.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 375, height: 812 })
  await setTheme(page, 'dark')
  await checkDashboardLayout(page)
  await page.waitForTimeout(500)
  await page.screenshot({
    path: '/tmp/phase6-shots/dashboard-mobile-dark.png',
    fullPage: true,
  })

  await page.goto('/recurring')
  await expect(
    page.getByRole('heading', { name: 'No recurring rules yet' }),
  ).toBeVisible()
  for (const title of ['Rent', 'Music subscription']) {
    await page
      .locator('header')
      .getByRole('button', { name: 'Create a rule' })
      .click()
    const form = page.getByRole('dialog', { name: 'New recurring rule' })
    await form.getByLabel('Title').fill(title)
    await form.getByLabel('Amount').fill(title === 'Rent' ? '15000' : '149')
    await form
      .getByLabel('Category')
      .selectOption({ label: title === 'Rent' ? 'Rent' : 'Entertainment' })
    await form.getByLabel('Frequency').selectOption({ label: 'Monthly' })
    await form.getByRole('button', { name: 'Create rule' }).click()
    await expect(form).toBeHidden()
    await expect(page.getByRole('article', { name: title })).toBeVisible()
  }
  await page.goto('/recurring')
  await expect(page.getByRole('article', { name: 'Rent' })).toBeVisible()
  await checkWidth(page)
  await page.screenshot({ path: '/tmp/phase6-shots/recurring-mobile.png' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await setTheme(page, 'light')
  await page.screenshot({ path: '/tmp/phase6-shots/recurring-desktop.png' })
  const rent = page.getByRole('article', { name: 'Rent' })
  const remove = rent.getByRole('button', { name: 'Delete', exact: true })
  await expect(remove).toBeDisabled()
  await remove.hover()
  await expect(rent.getByRole('tooltip')).toContainText(
    'Cancel the rule instead',
  )
})
