import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { HealthScoreCard } from '../../src/features/health-score/components/health-score-card'
import { healthScoreKeys } from '../../src/features/health-score/client/keys'
import type { HealthScoreDto } from '../../src/features/health-score/schema'

// Keep the Start server graph out of the browser bundle under test, exactly
// like the dashboard-page tests: the card reads a fixture seeded into the
// cache, and the mocked server function only answers when nothing is seeded.
vi.mock('../../src/features/health-score/server/functions', () => ({
  getHealthScore: vi.fn(),
}))

afterEach(cleanup)

const USER = 'user-1'
const MONTH = '2026-06'

const scoreFixture: HealthScoreDto = {
  month: MONTH,
  total: 68.5,
  components: [
    {
      id: 'savings-rate',
      label: 'Savings rate',
      maxPoints: 40,
      points: 40,
      status: 'ok',
      neutral: false,
      reason:
        'Your savings rate over the last 6 complete months was 32.0% — 20.0% or more earns the full 40 points.',
      inputs: [
        { label: 'Income, 2025-12 to 2026-05', value: '₹9,00,000.00' },
        { label: 'Expenses, 2025-12 to 2026-05', value: '₹6,12,000.00' },
        { label: 'Savings rate', value: '32.0%' },
      ],
    },
    {
      id: 'budget-discipline',
      label: 'Budget discipline',
      maxPoints: 20,
      points: 10,
      status: 'low',
      neutral: false,
      reason:
        '1 of 2 budgets on track, 1 over budget — each on-track budget earns full credit, a warning half, an over budget none.',
      inputs: [
        { label: 'Budgets on track', value: '1' },
        { label: 'At limit', value: '0' },
        { label: 'Budgets in warning', value: '0' },
        { label: 'Over budget', value: '1' },
      ],
    },
    {
      id: 'fixed-cost-burden',
      label: 'Fixed-cost burden',
      maxPoints: 15,
      points: 15,
      status: 'ok',
      neutral: false,
      reason:
        'Fixed costs are 28.0% of your average monthly income — 50.0% or less earns the full 15 points.',
      inputs: [
        { label: 'Fixed costs this month', value: '₹52,500.00' },
        { label: 'Average monthly income (6 months)', value: '₹1,50,000.00' },
        { label: 'Fixed-cost share', value: '28.0%' },
      ],
    },
    {
      id: 'subscription-load',
      label: 'Subscription load',
      maxPoints: 10,
      points: 5,
      status: 'neutral',
      neutral: true,
      reason:
        'Needs 2 more months of data — this component scores your last 6 complete months of income and expenses.',
      inputs: [{ label: 'Months of data', value: '4 of 6' }],
    },
    {
      id: 'net-worth-momentum',
      label: 'Net-worth momentum',
      maxPoints: 15,
      points: 7.5,
      status: 'neutral',
      neutral: true,
      reason:
        'Needs at least two months of net-worth history — save balances in two different months to measure momentum.',
      inputs: [
        { label: 'Net worth 6 months ago (—)', value: '—' },
        { label: 'Net worth now', value: '—' },
        { label: 'Change over six months', value: '—' },
      ],
    },
  ],
}

/** AC16.2: the low-data new user — every component neutral, total 50. */
const neutralFixture: HealthScoreDto = {
  ...scoreFixture,
  total: 50,
  components: scoreFixture.components.map((component) => ({
    ...component,
    points: component.maxPoints / 2,
    status: 'neutral',
    neutral: true,
  })),
}

/** Seeds the cache and renders the card (null = unseeded, loading path). */
function renderCard(seed: HealthScoreDto | null = scoreFixture) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (seed) client.setQueryData(healthScoreKeys.score(USER), seed)
  const { container } = render(
    <QueryClientProvider client={client}>
      <HealthScoreCard userId={USER} />
    </QueryClientProvider>,
  )
  return { container }
}

test('AC16.1: the card renders the total and all five components from the seeded cache', async () => {
  renderCard()

  const card = page.getByRole('region', { name: 'Financial health' })
  await expect.element(card.getByText('69', { exact: true })).toBeVisible()
  await expect.element(card.getByText('Score for June 2026')).toBeVisible()
  for (const label of [
    'Savings rate',
    'Budget discipline',
    'Fixed-cost burden',
    'Subscription load',
    'Net-worth momentum',
  ]) {
    await expect.element(card.getByText(label).first()).toBeVisible()
  }
  // Rounded points against the maximum, per component.
  await expect.element(page.getByText('40 / 40')).toBeVisible()
  await expect.element(page.getByText('10 / 20')).toBeVisible()
  await expect.element(page.getByText('8 / 15')).toBeVisible()

  // The seed alone answered: the server function was never called.
  const functions =
    await import('../../src/features/health-score/server/functions')
  expect(functions.getHealthScore).not.toHaveBeenCalled()
})

test('AC16.1: a component row expands to show its inputs and reason', async () => {
  renderCard()

  await page.getByText('Savings rate').first().click()
  await expect.element(page.getByText('₹9,00,000.00')).toBeVisible()
  await expect
    .element(
      page.getByText(
        'Your savings rate over the last 6 complete months was 32.0% — 20.0% or more earns the full 40 points.',
      ),
    )
    .toBeVisible()
})

test('AC16.2: a neutral row shows its Needs-data badge and reason without expanding', async () => {
  renderCard()

  await expect.element(page.getByText('Needs data').first()).toBeVisible()
  await expect
    .element(
      page.getByText(
        'Needs 2 more months of data — this component scores your last 6 complete months of income and expenses.',
      ),
    )
    .toBeVisible()
})

test('statuses colour the ring and the thin bars: ok green, low red, neutral amber', async () => {
  renderCard()

  await expect.element(page.getByText('40 / 40')).toBeVisible()
  expect(
    screen.getByRole('img', { name: 'Financial health score 69 of 100' })
      .className,
  ).toContain('text-success')
  expect(
    screen.getByRole('progressbar', {
      name: 'Savings rate: 40 of 40 points',
    }).className,
  ).toContain('progress-success')
  expect(
    screen.getByRole('progressbar', {
      name: 'Budget discipline: 10 of 20 points',
    }).className,
  ).toContain('progress-error')
  expect(
    screen.getByRole('progressbar', {
      name: 'Subscription load: 5 of 10 points',
    }).className,
  ).toContain('progress-warning')
})

test('AC16.2: a low-data new user sees the neutral-50 ring with every component explained', async () => {
  renderCard(neutralFixture)

  const ring = screen.getByRole('img', {
    name: 'Financial health score 50 of 100',
  })
  expect(ring.className).toContain('text-warning')
  await expect
    .element(
      page.getByText(
        'Components marked “Needs data” are missing inputs — they score half their points until the data exists.',
      ),
    )
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        'Needs at least two months of net-worth history — save balances in two different months to measure momentum.',
      ),
    )
    .toBeVisible()
})

test('loading shows the skeleton instead of a blank card', async () => {
  const functions =
    await import('../../src/features/health-score/server/functions')
  vi.mocked(functions.getHealthScore).mockReturnValue(
    new Promise<HealthScoreDto>(() => {}),
  )

  const { container } = renderCard(null)
  await expect
    .element(page.getByText('Loading the health score…'))
    .toBeVisible()
  // Skeletons are aria-hidden shimmer bars; no ring, no rows yet.
  expect(container.querySelector('.skeleton')).not.toBeNull()
  expect(screen.queryByRole('progressbar')).toBeNull()
})

test('"How this is calculated" expands with the weights and thresholds', async () => {
  renderCard()

  await page.getByText('How this is calculated').click()
  await expect.element(page.getByText(/Savings rate \(40 pts\)/)).toBeVisible()
  await expect
    .element(page.getByText(/20% or more earns the full points/))
    .toBeVisible()
  await expect
    .element(page.getByText(/50% of your average monthly income/))
    .toBeVisible()
  await expect
    .element(page.getByText(/net-worth change over 6 months/))
    .toBeVisible()
})

test('AC16.4: the published formula says a budget used exactly to its limit counts as on track', async () => {
  renderCard()

  await page.getByText('How this is calculated').click()
  await expect
    .element(
      page.getByText(
        /each on-track budget earns full credit \(a budget used exactly to its limit counts as on track\)/,
      ),
    )
    .toBeVisible()
})

test('AC16.4: a budget at its limit is listed in the inputs, at full points, with the reason', async () => {
  renderCard({
    ...scoreFixture,
    total: 78.5, // +10: budget discipline 10 → 20
    components: scoreFixture.components.map((component) =>
      component.id === 'budget-discipline'
        ? {
            ...component,
            points: 20,
            status: 'ok',
            reason:
              '1 of 1 budget on track — each on-track budget earns full credit, a warning half, an over budget none. A budget used exactly to its limit counts as on track.',
            inputs: [
              { label: 'Budgets on track', value: '1' },
              { label: 'At limit', value: '1' },
              { label: 'Budgets in warning', value: '0' },
              { label: 'Over budget', value: '0' },
            ],
          }
        : component,
    ),
  })

  await page.getByText('Budget discipline').first().click()
  await expect.element(page.getByText('20 / 20')).toBeVisible()
  await expect.element(page.getByText('At limit').first()).toBeVisible()
  await expect
    .element(
      page.getByText(
        '1 of 1 budget on track — each on-track budget earns full credit, a warning half, an over budget none. A budget used exactly to its limit counts as on track.',
      ),
    )
    .toBeVisible()
})
