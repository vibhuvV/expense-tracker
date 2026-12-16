import { expect, test } from '@playwright/test'

test('Chromium can install Expense Tracker with its standalone launcher and icons', async ({
  page,
  context,
}) => {
  await page.goto('/login')
  const cdp = await context.newCDPSession(page)
  const { errors, data } = await cdp.send('Page.getAppManifest')
  expect(errors).toEqual([])
  expect(JSON.parse(data!)).toMatchObject({
    name: 'Expense Tracker',
    display: 'standalone',
    start_url: '/dashboard',
    scope: '/',
  })
  const report = await cdp.send('Page.getInstallabilityErrors')
  expect(report.installabilityErrors).toEqual([])

  const appleIcon = await page
    .locator('link[rel="apple-touch-icon"]')
    .getAttribute('href')
  const sizes = await page.evaluate(async (src) => {
    const icon = new Image()
    icon.src = src
    await icon.decode()
    return [icon.naturalWidth, icon.naturalHeight]
  }, appleIcon!)
  expect(sizes).toEqual([180, 180])
})

test('an offline launch offers a retry that preserves the sign-in guard', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/login')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })

  await context.setOffline(true)
  const response = await page.goto('/dashboard')
  expect(response?.fromServiceWorker()).toBe(true)
  expect(response?.headers()['cache-control']).toBe('no-store')
  await expect(
    page.getByRole('heading', { name: "You're offline" }),
  ).toBeVisible()

  await context.setOffline(false)
  await page.getByRole('link', { name: 'Try again' }).click()
  await expect(page).toHaveURL('/login?redirect=%2Fdashboard')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(await page.evaluate(() => caches.keys())).toEqual([])
})
