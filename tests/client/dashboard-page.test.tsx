import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import type {
  DashboardMonth,
  MonthInsights,
} from '../../src/features/insights/schema'
import type { UpcomingBills } from '../../src/features/recurring/schema'
import { DashboardPage } from '../../src/features/insights/components/dashboard-page'
import { insightsKeys } from '../../src/features/insights/client/queries'
import { upcomingKeys } from '../../src/features/recurring/client/queries'

// Keep the Start server graph out of the browser bundle under test, exactly
// like the calendar-page tests: queries read fixtures seeded into the cache,
// and the mocked server functions only answer when a key is left unseeded.
vi.mock('../../src/features/insights/server/functions', () => ({
  getDashboardMonth: vi.fn(),
  getMonthInsights: vi.fn(),
}))
vi.mock('../../src/features/recurring/server/functions', () => ({
  listRules: vi.fn(),
  getRule: vi.fn(),
  getRuleDraftFromTransaction: vi.fn(),
  getUpcomingBills: vi.fn(),
  calendarMonth: vi.fn(),
  calendarDay: vi.fn(),
  createRule: vi.fn(),
  updateRule: vi.fn(),
  pauseRule: vi.fn(),
  resumeRule: vi.fn(),
  cancelRule: vi.fn(),
  deleteRule: vi.fn(),
}))

afterEach(cleanup)

const USER = 'user-1'
const TODAY = '2026-06-15'
const MONTH = '2026-06'

const MONTHS12 = [
  '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
  '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06',
] as const

const INR = (amountMinor: number) => [{ currency: 'INR', amountMinor }]

const dashboardFixture: DashboardMonth = {
  month: MONTH,
  kpis: {
    income: INR(25_000_000),
    expenses: INR(18_000_000),
    savings: INR(7_000_000),
    savingsRate: [{ currency: 'INR', rate: 0.28 }],
  },
  deltas: {
    income: [{ currency: 'INR', amountMinor: 3_000_000, percent: 0.14 }],
    expenses: [{ currency: 'INR', amountMinor: -1_200_000, percent: -0.06 }],
  },
  fixedVsVariable: { fixed: INR(9_000_000), variable: INR(9_000_000) },
  series: {
    months: MONTHS12.map((entry) => ({
      month: entry,
      income: INR(entry === MONTH ? 25_000_000 : 22_000_000),
      expenses: INR(entry === MONTH ? 18_000_000 : 19_200_000),
    })),
  },
  categories: {
    slices: [
      {
        categoryId: 'cat-rent',
        categoryName: 'Rent',
        categoryColor: '#8b5cf6',
        categoryIcon: 'house',
        currency: 'INR',
        amountMinor: 9_000_000,
        sharePercent: 50,
        transactionCount: 2,
      },
      {
        categoryId: 'cat-groceries',
        categoryName: 'Groceries',
        categoryColor: '#22c55e',
        categoryIcon: 'shopping-cart',
        currency: 'INR',
        amountMinor: 6_000_000,
        sharePercent: 33.3,
        transactionCount: 12,
      },
    ],
    other: INR(3_000_000),
    totals: INR(18_000_000),
  },
}

const cardsFixture: MonthInsights = {
  month: MONTH,
  cards: [
    {
      id: 'spike-groceries',
      severity: 'warning',
      title: 'Groceries are up 25% on May',
      body: 'You spent ₹60,000.00 on Groceries this month.',
      reason: 'Groceries grew by at least 20% and ₹500.00 versus last month.',
      link: '/transactions?month=2026-06&categoryId=cat-groceries&kind=expense',
    },
  ],
}

const upcomingFixture: UpcomingBills = {
  today: TODAY,
  month: MONTH,
  items: [
    {
      ruleId: 'rule-rent',
      title: 'Rent',
      kind: 'expense',
      amountMinor: 2_500_000,
      currency: 'INR',
      categoryName: 'Rent',
      categoryColor: '#8b5cf6',
      categoryIcon: 'house',
      dueDate: '2026-06-18',
      daysUntil: 3,
      postsToday: false,
    },
  ],
  next30DaysTotals: INR(2_500_000),
  monthGrid: { month: MONTH, days: [], totals: [] },
}

const emptyDashboardFixture: DashboardMonth = {
  ...dashboardFixture,
  kpis: {
    income: INR(0),
    expenses: INR(0),
    savings: INR(0),
    savingsRate: [{ currency: 'INR', rate: null }],
  },
}

function renderDashboard(overrides?: {
  dashboard?: DashboardMonth
  cards?: MonthInsights
  upcoming?: UpcomingBills
  /** Leave the dashboard month unseeded (error / loading paths). */
  omitDashboard?: boolean
  /** Leave the cards unseeded so the mocked server fn answers. */
  omitCards?: boolean
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (!overrides?.omitDashboard) {
    client.setQueryData(
      insightsKeys.dashboard(USER, MONTH),
      overrides?.dashboard ?? dashboardFixture,
    )
  }
  if (!overrides?.omitCards) {
    client.setQueryData(
      insightsKeys.cards(USER, MONTH),
      overrides?.cards ?? cardsFixture,
    )
  }
  client.setQueryData(
    upcomingKeys.bills(USER),
    overrides?.upcoming ?? upcomingFixture,
  )
  const onMonthChange = vi.fn()
  const onOpenTransactions = vi.fn()
  const onSeeAllBills = vi.fn()
  const { container } = render(
    <QueryClientProvider client={client}>
      <DashboardPage
        userId={USER}
        today={TODAY}
        month={MONTH}
        onMonthChange={onMonthChange}
        onOpenTransactions={onOpenTransactions}
        onSeeAllBills={onSeeAllBills}
      />
    </QueryClientProvider>,
  )
  return { container, onMonthChange, onOpenTransactions, onSeeAllBills }
}

test('AC7.2: KPI cards show the month per currency, with deltas and rate', async () => {
  renderDashboard()

  await expect.element(page.getByText('₹2,50,000.00').first()).toBeVisible()
  await expect.element(page.getByText('₹1,80,000.00').first()).toBeVisible()
  // Signed savings and the savings rate (a read-model ratio, display-rounded).
  await expect.element(page.getByText('+₹70,000.00')).toBeVisible()
  await expect.element(page.getByText('28%')).toBeVisible()
  // Month-over-month deltas: income up (good), expenses down (good).
  await expect.element(page.getByText('14%').first()).toBeVisible()
  await expect.element(page.getByText('-6%').first()).toBeVisible()
})

test('task 5.4: every chart has a visually hidden text-equivalent table', async () => {
  renderDashboard()

  const trend = page.getByRole('table', {
    name: /Income, expenses and savings — last 12 months/,
  })
  await expect.element(trend).toBeInTheDocument()
  // The trend table carries all 12 months with exact amounts.
  await expect
    .element(trend.getByText('₹2,20,000.00').first())
    .toBeInTheDocument()

  await expect
    .element(page.getByRole('table', { name: /Spending by category/ }))
    .toBeInTheDocument()
  await expect
    .element(page.getByRole('table', { name: /This month vs last month/ }))
    .toBeInTheDocument()
  await expect
    .element(page.getByRole('table', { name: /Fixed vs variable spending/ }))
    .toBeInTheDocument()
})

test('AC7.5: insight cards expand "Why am I seeing this?" and link out', async () => {
  renderDashboard()

  const reason = page.getByText(cardsFixture.cards[0]!.reason)
  await expect.element(reason).not.toBeVisible()

  await page.getByText('Why am I seeing this?').click()
  await expect.element(reason).toBeVisible()

  const link = page.getByRole('link', { name: 'View transactions' })
  await expect
    .element(link)
    .toHaveAttribute('href', cardsFixture.cards[0]!.link)
})

test('AC7.6: an empty month shows the EmptyState instead of charts', async () => {
  const { onOpenTransactions } = renderDashboard({
    dashboard: emptyDashboardFixture,
    cards: { month: MONTH, cards: [] },
  })

  await expect
    .element(
      page.getByRole('heading', { name: 'No transactions in June 2026' }),
    )
    .toBeVisible()
  // Quick-add pointer: the empty state names the N shortcut and links out.
  await expect.element(page.getByText(/press N anywhere/)).toBeVisible()
  await expect
    .element(page.getByRole('table', { name: /Spending by category/ }))
    .not.toBeInTheDocument()

  await page.getByRole('button', { name: 'Go to Transactions' }).click()
  expect(onOpenTransactions).toHaveBeenCalledWith(MONTH)
})

test('AC7.1: the month selector asks the route for the adjacent month', async () => {
  const { onMonthChange } = renderDashboard()

  await page
    .getByRole('button', { name: 'Previous month, May 2026' })
    .click()
  expect(onMonthChange).toHaveBeenCalledWith('2026-05')

  // "Today" is inert while the current month is already on screen.
  await expect
    .element(page.getByRole('button', { name: /Back to the current month/ }))
    .toBeDisabled()
})

test('AC7.6: a failed load shows an alert with Try again, never a blank page', async () => {
  const functions = await import(
    '../../src/features/insights/server/functions'
  )
  vi.mocked(functions.getDashboardMonth).mockRejectedValue(
    new Response(null, { status: 500 }),
  )
  vi.mocked(functions.getMonthInsights).mockRejectedValue(
    new Response(null, { status: 500 }),
  )

  renderDashboard({ omitDashboard: true, omitCards: true })

  await expect
    .element(page.getByText('Could not load the dashboard.'))
    .toBeVisible()
  // The month-independent upcoming widget still renders beside the alert.
  await expect.element(page.getByText(/In 3 days/)).toBeVisible()
})

test('loading shows skeletons instead of a blank page', async () => {
  const functions = await import(
    '../../src/features/insights/server/functions'
  )
  vi.mocked(functions.getDashboardMonth).mockReturnValue(
    new Promise<DashboardMonth>(() => {}),
  )

  const { container } = renderDashboard({ omitDashboard: true })
  await expect.element(page.getByText('Loading the dashboard…')).toBeVisible()
  // Skeletons are aria-hidden shimmer bars; the alert region stays absent.
  expect(container.querySelector('.skeleton')).not.toBeNull()
})

test('the upcoming-bills widget links its first bills and points at the calendar', async () => {
  const { onSeeAllBills } = renderDashboard({ cards: { month: MONTH, cards: [] } })

  const widget = page.getByRole('region', { name: 'Upcoming bills' })
  await expect.element(widget.getByText('Rent')).toBeVisible()
  await expect.element(widget.getByText(/In 3 days/)).toBeVisible()
  await expect
    .element(page.getByText('₹25,000.00').first())
    .toBeVisible()

  await widget
    .getByRole('button', { name: /See all on the calendar/ })
    .click()
  expect(onSeeAllBills).toHaveBeenCalledTimes(1)
})
