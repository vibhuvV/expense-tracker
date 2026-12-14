import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { page } from 'vitest/browser'

import { InsightCard } from '../../src/features/insights/components/insight-card'
import type { InsightCard as InsightCardDto } from '../../src/features/insights/schema'

afterEach(cleanup)

const warningCard: InsightCardDto = {
  id: 'spike-groceries',
  severity: 'warning',
  title: 'Groceries are up 25% on May',
  body: 'You spent ₹60,000.00 on Groceries this month, ₹12,000.00 more than last month.',
  reason:
    'This card appears because Groceries spending grew by at least 20% and at least ₹500.00 compared with last month.',
  link: '/transactions?month=2026-06&categoryId=c1&kind=expense',
}

test('an insight card renders its severity, title and body', () => {
  const { container } = render(<InsightCard card={warningCard} />)

  const card = container.querySelector('article')
  expect(card?.getAttribute('data-severity')).toBe('warning')
  expect(page.getByRole('heading', { name: warningCard.title })).toBeTruthy()
  expect(page.getByText(warningCard.body)).toBeTruthy()
  expect(page.getByText('warning')).toBeTruthy()
})

test('"Why am I seeing this?" keeps the reason folded until expanded', async () => {
  render(<InsightCard card={warningCard} />)

  // Folded: the reason exists in the DOM but is not shown.
  const reason = page.getByText(warningCard.reason)
  await expect.element(reason).not.toBeVisible()

  await page.getByText('Why am I seeing this?').click()
  await expect.element(page.getByText(warningCard.reason)).toBeVisible()
})

test('the card links into the pre-filtered transactions list', async () => {
  render(<InsightCard card={warningCard} />)

  const link = page.getByRole('link', { name: 'View transactions' })
  await expect.element(link).toBeVisible()
  await expect.element(link).toHaveAttribute('href', warningCard.link)
})

test('critical and info cards use their own severity treatment', () => {
  const critical: InsightCardDto = { ...warningCard, severity: 'critical' }
  const { container } = render(<InsightCard card={critical} />)
  expect(container.querySelector('article')?.getAttribute('data-severity')).toBe(
    'critical',
  )
  expect(page.getByText('critical')).toBeTruthy()

  cleanup()
  const info: InsightCardDto = { ...warningCard, severity: 'info' }
  const second = render(<InsightCard card={info} />)
  expect(
    second.container.querySelector('article')?.getAttribute('data-severity'),
  ).toBe('info')
})
