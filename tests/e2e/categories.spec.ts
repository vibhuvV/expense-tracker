import { randomUUID } from 'node:crypto'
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

test('categories persist through real browser server-function calls', async ({
  page,
}) => {
  const email = `categories-${randomUUID()}@example.test`
  const password = 'correct-horse-battery'
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/signup')
  await page.getByLabel('Name').fill('Categories E2E')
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
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('link', { name: /Categories/ }).click()
  await expect(page).toHaveURL('/settings/categories')
  const active = page.getByRole('region', { name: 'Active' })
  const archived = page.getByRole('region', { name: 'Archived' })
  await expect(active.getByRole('article', { name: 'Rent' })).toContainText(
    'Fixed',
  )

  const addButton = page.getByRole('button', { name: 'Add category' })
  const addDialog = page.getByRole('dialog', { name: 'Add category' })
  await addButton.click()
  await addDialog.getByLabel('Name').fill('Kids')
  await addDialog.getByRole('radio', { name: 'Teal' }).check()
  await addDialog.getByLabel('Icon').selectOption('gift')
  await addDialog.getByRole('button', { name: 'Add category' }).click()
  await expect(addDialog).toBeHidden()
  await expect(addButton).toBeFocused()
  await expect(active.getByRole('article', { name: 'Kids' })).toBeVisible()

  await addButton.click()
  await addDialog.getByLabel('Name').fill('kids')
  await addDialog.getByRole('button', { name: 'Add category' }).click()
  await expect(addDialog.getByRole('alert')).toContainText(
    'already have an expense category',
  )
  await expect(addDialog.getByLabel('Name')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await page.keyboard.press('Escape')
  await expect(addDialog).toBeHidden()
  await expect(addButton).toBeFocused()

  await active.getByRole('button', { name: 'Archive Rent' }).click()
  await expect(archived.getByRole('article', { name: 'Rent' })).toBeVisible()
  await active.getByRole('button', { name: 'Move Kids down' }).click()
  await expect(active.getByRole('heading', { level: 3 }).nth(1)).toHaveText(
    'Kids',
  )
  await page.reload()
  await expect(active.getByRole('heading', { level: 3 }).nth(1)).toHaveText(
    'Kids',
  )

  await page.setViewportSize({ width: 1280, height: 800 })
  // Regression (Phase 2 review): the sidebar footer's theme toggle once
  // overflowed its 240 px column — the column must never scroll sideways.
  // The theme control now lives next to the brand as a compact dropdown.
  const sidebar = page.getByRole('complementary')
  await expect(sidebar).toBeVisible()
  const sidebarOverflow = await sidebar.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  )
  expect(sidebarOverflow).toBeLessThanOrEqual(0)
  const themeTrigger = sidebar.getByRole('button', { name: /^Theme:/ })
  await expect(themeTrigger).toBeVisible()
  await themeTrigger.click()
  const themeMenu = page.getByRole('menu', { name: 'Theme' })
  await expect(
    themeMenu.getByRole('menuitemradio', { name: 'Light' }),
  ).toBeVisible()
  await expect(
    themeMenu.getByRole('menuitemradio', { name: 'Dark' }),
  ).toBeVisible()
  await expect(
    themeMenu.getByRole('menuitemradio', { name: 'System' }),
  ).toBeVisible()
  await page.keyboard.press('Escape')

  await active.getByRole('button', { name: 'Edit Food & Dining' }).click()
  const editDialog = page.getByRole('dialog', { name: 'Edit category' })
  await editDialog.getByLabel('Name').fill('Eating out')
  await editDialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(editDialog).toBeHidden()
  await expect(
    active.getByRole('article', { name: 'Eating out' }),
  ).toBeVisible()

  await archived.getByRole('button', { name: 'Restore Rent' }).click()
  await expect(active.getByRole('article', { name: 'Rent' })).toBeVisible()
  await active.getByRole('button', { name: 'Delete Kids' }).click()
  await page
    .getByRole('dialog', { name: 'Delete category' })
    .getByRole('button', { name: 'Delete category' })
    .click()
  await expect(active.getByRole('article', { name: 'Kids' })).toHaveCount(0)

  await page.getByRole('tab', { name: 'Income' }).click()
  await expect(page).toHaveURL('/settings/categories?kind=income')
  await expect(active.getByRole('article', { name: 'Salary' })).toBeVisible()
})
