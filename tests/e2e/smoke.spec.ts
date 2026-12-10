import { expect, test } from '@playwright/test'

// Runs against the dev server started by the Playwright `webServer` (baseURL in the
// config). All routes are public placeholders in Phase 0 — no login involved.
test.describe('app shell smoke', () => {
  test('desktop shows the app name, sidebar nav and no bottom tab bar', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/dashboard')

    await expect(
      page.getByRole('link', { name: 'Expense Tracker' }),
    ).toBeVisible()
    await expect(
      page.getByRole('navigation', { name: 'Primary' }),
    ).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Mobile' })).toBeHidden()
  })

  test('mobile shows the bottom tab bar instead of the sidebar', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto('/dashboard')

    await expect(page.getByRole('navigation', { name: 'Mobile' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeHidden()
  })
})
