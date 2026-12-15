/**
 * Simulator page (task 8.3, AC15.1–AC15.3) — browser-mode component tests.
 * The page is purely client-side (no query cache, no server functions), so
 * the component renders without providers. Expected amounts are pinned by
 * tests/unit/simulator.test.ts, which proves the engine itself; here we
 * assert the FORMATTED output the user sees.
 *
 * Defaults: ₹10,000/month, 10 years, 12 % return, 6 % inflation, no lump
 * sum or step-up (the PRD's manual-verify scenario).
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'

import { SimulatorPage } from '../../src/features/simulator/components/simulator-page'

afterEach(cleanup)

const DEFAULTS = {
  nominal: '₹23,00,386.88',
  real: '₹12,84,524.02',
  invested: '₹12,00,000.00',
  growth: '₹11,00,386.88',
}

function renderSimulator() {
  render(<SimulatorPage />)
  return {
    summary: page.getByRole('region', { name: 'Projection summary' }),
    yearly: page.getByRole('region', { name: 'Year-by-year projection' }),
  }
}

test('AC15.2: the defaults compute the whole projection on first paint', async () => {
  const { summary, yearly } = renderSimulator()

  await expect.element(summary.getByText(DEFAULTS.nominal)).toBeVisible()
  await expect.element(summary.getByText(DEFAULTS.real)).toBeVisible()
  await expect.element(summary.getByText(DEFAULTS.invested)).toBeVisible()
  await expect.element(summary.getByText(DEFAULTS.growth)).toBeVisible()

  // Yearly table: year 1 and year 10 carry the engine's pinned amounts.
  await expect
    .element(yearly.getByText('₹1,26,825.02')) // year 1 nominal
    .toBeVisible()
  await expect
    .element(yearly.getByText(DEFAULTS.nominal)) // year 10 = the corpus row
    .toBeVisible()

  // The chart's sr-only text table exists outside the hydration boundary.
  const chartTable = page.getByRole('table', { name: /Corpus growth by year/ })
  await expect.element(chartTable).toBeInTheDocument()
  await expect.element(chartTable.getByText(DEFAULTS.real)).toBeInTheDocument()
})

test('AC15.3: the page states it is an illustration and that nothing is saved', async () => {
  renderSimulator()

  await expect
    .element(page.getByText(/Illustration only — not financial advice/))
    .toBeVisible()
  await expect.element(page.getByText(/nothing is saved/)).toBeVisible()
})

test('AC15.1: editing a valid input recomputes immediately', async () => {
  const { summary } = renderSimulator()

  await page.getByRole('textbox', { name: 'Years' }).fill('20')

  // Pinned 20-year projection (same contract as the unit suite).
  await expect.element(summary.getByText('₹98,92,553.67')).toBeVisible()
  await expect.element(summary.getByText('₹30,84,545.00')).toBeVisible()
  await expect.element(summary.getByText('₹24,00,000.00')).toBeVisible()
  // The old horizon's number is gone.
  expect(summary.getByText(DEFAULTS.nominal).elements()).toHaveLength(0)
})

test('an invalid field shows the contract message and holds the projection', async () => {
  renderSimulator()

  const saving = page.getByRole('textbox', { name: 'Monthly saving' })
  await saving.fill('')
  await userEvent.tab() // blur runs the contract's onBlur validator

  await expect.element(page.getByText('Enter an amount.')).toBeVisible()
  await expect
    .element(page.getByText('Waiting for valid numbers'))
    .toBeVisible()
  expect(
    page.getByRole('region', { name: 'Projection summary' }).elements(),
  ).toHaveLength(0)
})

test('negative and out-of-range inputs show their own contract messages', async () => {
  renderSimulator()

  const saving = page.getByRole('textbox', { name: 'Monthly saving' })
  await saving.fill('-5')
  await userEvent.tab()
  await expect
    .element(page.getByText('The amount must be positive.'))
    .toBeVisible()

  // Back to valid, then an out-of-range horizon.
  await saving.fill('10,000')
  const years = page.getByRole('textbox', { name: 'Years' })
  await years.fill('0')
  await userEvent.tab()
  await expect
    .element(page.getByText('Choose between 1 and 50 years.'))
    .toBeVisible()
})
