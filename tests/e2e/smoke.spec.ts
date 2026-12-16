import { expect, test } from '@playwright/test'

// Phase 1: every page except the auth ones sits behind the session guard, so
// the Phase 0 shell smoke now asserts the signed-out redirect instead of the
// shell itself; the auth.spec.ts journey covers the signed-in shell.
test.describe('auth guard smoke', () => {
  test('a logged-out visit to /dashboard lands on /login', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/dashboard')

    await expect(page).toHaveURL(/\/login\?redirect=/)
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  })

  test('anonymous calendar visits preserve the destination', async ({
    page,
  }) => {
    await page.goto('/calendar')
    await expect(page).toHaveURL(/\/login\?redirect=%2Fcalendar$/)
  })

  test('the login page fits at 375 px without horizontal scroll', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto('/login')

    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth,
    )
    expect(scrollWidth).toBeLessThanOrEqual(375)
  })
})

test('password icon explains its action on hover and keyboard focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/login')
  const show = page.getByRole('button', { name: 'Show password' })
  const tip = page.getByRole('tooltip')
  await show.hover()
  await expect(tip).toHaveText('Show password')
  await expect(tip).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(tip).toBeHidden()
  await show.click()
  await expect(tip).toBeHidden()
  await page.getByLabel('Password', { exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(tip).toHaveText('Hide password')
  await page.keyboard.press('Tab')
  await expect(tip).toBeHidden()
})

test('auth pages fit in a desktop viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const route of [
    '/login',
    '/signup',
    '/forgot-password',
    '/reset-password',
    '/verify-email',
  ]) {
    await page.goto(route)
    const formPane = page.getByRole('main')
    await expect(formPane.getByRole('heading', { level: 1 })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBe(900)
    expect(
      await formPane.evaluate((pane) => pane.scrollHeight - pane.clientHeight),
    ).toBe(0)
  }
})

test('on a short phone screen only the form pane scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await page.goto('/signup')

  const formPane = page.getByRole('main')
  const brand = page.getByRole('complementary')
  const name = page.getByLabel('Name', { exact: true })
  await expect(name).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(
    480,
  )

  const brandTop = (await brand.boundingBox())?.y
  const submit = formPane.getByRole('button', { name: 'Create account' })
  await submit.scrollIntoViewIfNeeded()
  await expect(submit).toBeInViewport({ ratio: 1 })
  expect(await formPane.evaluate((pane) => pane.scrollTop)).toBeGreaterThan(0)
  expect((await brand.boundingBox())?.y).toBe(brandTop)
})
