import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import type {
  DashboardMonth,
  MonthInsights,
} from '../../src/features/insights/schema'
import type { UpcomingBills } from '../../src/features/recurring/schema'
import type { BudgetMonth } from '../../src/features/budgets/schema'
import type { GoalDto } from '../../src/features/goals/schema'
import { DashboardPage } from '../../src/features/insights/components/dashboard-page'
import { insightsKeys } from '../../src/features/insights/client/queries'
import { budgetsKeys } from '../../src/features/budgets/client/queries'
import { goalsKeys } from '../../src/features/goals/client/queries'
import { upcomingKeys } from '../../src/features/recurring/client/queries'

// Keep the Start server graph out of the browser bundle under test, exactly
// like the calendar-page tests: queries read fixtures seeded into the cache,
// and the mocked server functions only answer when a key is left unseeded.
vi.mock('../../src/features/insights/server/functions', () => ({
  getDashboardMonth: vi.fn(),
  getMonthInsights: vi.fn(),
}))
vi.mock('../../src/features/recurring/server/functions', () => ({
  listRuleTrash: vi.fn(),
  restoreRule: vi.fn(),
  purgeRule: vi.fn(),
  listRules: vi.fn(),
  listRuleRevisions: vi.fn(),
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
vi.mock('../../src/features/budgets/server/functions', () => ({
  listBudgetTrash: vi.fn(),
  restoreBudget: vi.fn(),
  purgeBudget: vi.fn(),
  listBudgetsForMonth: vi.fn(),
  setBudget: vi.fn(),
  removeBudget: vi.fn(),
}))
vi.mock('../../src/features/goals/server/functions', () => ({
  listGoalTrash: vi.fn(),
  unarchiveGoal: vi.fn(),
  purgeGoal: vi.fn(),
  listGoals: vi.fn(),
  createGoal: vi.fn(),
  updateGoal: vi.fn(),
  archiveGoal: vi.fn(),
  achieveGoal: vi.fn(),
  addGoalEntry: vi.fn(),
  withdrawGoalEntry: vi.fn(),
}))

afterEach(cleanup)

const USER = 'user-1'
const TODAY = '2026-06-15'
const MONTH = '2026-06'

const MONTHS12 = [
  '2025-07',
  '2025-08',
  '2025-09',
  '2025-10',
  '2025-11',
  '2025-12',
  '2026-01',
  '2026-02',
  '2026-03',
  '2026-04',
  '2026-05',
  '2026-06',
] as const

const INR = (amountMinor: number) => [{ currency: 'INR', amountMinor }]

const dashboardFixture: DashboardMonth = {
  month: MONTH,
  cashFlow: [],
  investments: [{ currency: 'INR', amountMinor: 12_300 }],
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
      isInvestment: false,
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
  investments: [],
  kpis: {
    income: INR(0),
    expenses: INR(0),
    savings: INR(0),
    savingsRate: [{ currency: 'INR', rate: null }],
  },
}

const budgetsFixture: BudgetMonth = {
  month: MONTH,
  budgets: [
    {
      id: 'budget-groceries',
      categoryId: 'cat-groceries',
      categoryName: 'Groceries',
      categoryColor: '#22c55e',
      categoryIcon: 'shopping-cart',
      currency: 'INR',
      budgetMinor: 500_000,
      spentMinor: 400_000,
      remainingMinor: 100_000,
      status: 'warning',
      reason: '₹1,000.00 left of ₹5,000.00 — 80 % or more used.',
      categoryIsFixed: false,
      effectiveFrom: `${MONTH}-01`,
      periodKind: 'monthly',
      baseMinor: 500_000,
      carryInMinor: 0,
      carriesOutMinor: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
      openingCarryMinor: 0,
      carryCapMinor: null,
    },
  ],
  unbudgeted: [],
  coverage: [],
}

const goalsFixture: GoalDto[] = [
  {
    id: 'goal-japan',
    name: 'Japan trip',
    status: 'active',
    targetMinor: 1_000_000_00,
    currency: 'INR',
    targetDate: '2027-06-01',
    savedMinor: 300_000_00,
    remainingMinor: 700_000_00,
    progressPercent: 0.3,
    requiredMonthlySavingMinor: 10_000_00,
    entryCount: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
  },
]

function renderDashboard(overrides?: {
  dashboard?: DashboardMonth
  cards?: MonthInsights
  upcoming?: UpcomingBills
  budgets?: BudgetMonth
  goals?: GoalDto[]
  /** Leave the dashboard month unseeded (error / loading paths). */
  omitDashboard?: boolean
  /** Leave the cards unseeded so the mocked server fn answers. */
  omitCards?: boolean
  /** Leave the Phase 6 widgets unseeded (pending widgets show skeletons). */
  omitBudgets?: boolean
  omitGoals?: boolean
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
  if (!overrides?.omitBudgets) {
    client.setQueryData(
      budgetsKeys.month(USER, MONTH),
      overrides?.budgets ?? budgetsFixture,
    )
  }
  if (!overrides?.omitGoals) {
    client.setQueryData(goalsKeys.list(USER), overrides?.goals ?? goalsFixture)
  }
  client.setQueryData(
    upcomingKeys.bills(USER),
    overrides?.upcoming ?? upcomingFixture,
  )
  const onMonthChange = vi.fn()
  const onOpenTransactions = vi.fn()
  const onSeeAllBills = vi.fn()
  const onSeeAllBudgets = vi.fn()
  const onSeeAllGoals = vi.fn()
  const { container } = render(
    <QueryClientProvider client={client}>
      <DashboardPage
        userId={USER}
        today={TODAY}
        month={MONTH}
        onMonthChange={onMonthChange}
        onOpenTransactions={onOpenTransactions}
        onSeeAllBills={onSeeAllBills}
        onSeeAllBudgets={onSeeAllBudgets}
        onSeeAllGoals={onSeeAllGoals}
      />
    </QueryClientProvider>,
  )
  return {
    container,
    onMonthChange,
    onOpenTransactions,
    onSeeAllBills,
    onSeeAllBudgets,
    onSeeAllGoals,
  }
}

test('AC7.2: KPI cards show the month per currency, with deltas and rate', async () => {
  renderDashboard()

  await expect.element(page.getByText('₹2,50,000.00').first()).toBeVisible()
  await expect.element(page.getByText('₹1,80,000.00').first()).toBeVisible()
  // Signed savings and the savings rate (a read-model ratio, display-rounded).
  await expect.element(page.getByText('+₹70,000.00')).toBeVisible()
  await expect
    .element(page.getByRole('heading', { name: 'Monthly investments' }))
    .toBeVisible()
  await expect.element(page.getByText('₹123.00')).toBeVisible()
  await expect.element(page.getByText('28%')).toBeVisible()
  // Month-over-month deltas: income up (good), expenses down (good).
  await expect.element(page.getByText('14%').first()).toBeVisible()
  await expect.element(page.getByText('-6%').first()).toBeVisible()
})

test('FIN-01: after spending and investments shows with its helper after opt-in', async () => {
  renderDashboard({
    dashboard: {
      ...dashboardFixture,
      investmentReporting: true,
      afterSpendingAndInvestments: INR(12_055_595),
    },
  })

  await expect
    .element(
      page.getByRole('heading', { name: 'After spending and investments' }),
    )
    .toBeVisible()
  await expect.element(page.getByText('₹1,20,555.95')).toBeVisible()
  await expect
    .element(page.getByText(/Income left after consumption/))
    .toBeVisible()
})

test('FIN-01: the residual line is absent before opt-in', () => {
  const { container } = renderDashboard()
  // The read model omits the field before opt-in; the line must not exist.
  expect(container.textContent).not.toContain('After spending and investments')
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

  await page.getByRole('button', { name: 'Previous month, May 2026' }).click()
  expect(onMonthChange).toHaveBeenCalledWith('2026-05')

  // "Today" is inert while the current month is already on screen.
  await expect
    .element(page.getByRole('button', { name: /Back to the current month/ }))
    .toBeDisabled()
})

test('AC7.6: a failed load shows an alert with Try again, never a blank page', async () => {
  const functions = await import('../../src/features/insights/server/functions')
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
  const functions = await import('../../src/features/insights/server/functions')
  vi.mocked(functions.getDashboardMonth).mockReturnValue(
    new Promise<DashboardMonth>(() => {}),
  )

  const { container } = renderDashboard({ omitDashboard: true })
  await expect.element(page.getByText('Loading the dashboard…')).toBeVisible()
  // Skeletons are aria-hidden shimmer bars; the alert region stays absent.
  expect(container.querySelector('.skeleton')).not.toBeNull()
})

test('the upcoming-bills widget links its first bills and points at the calendar', async () => {
  const { onSeeAllBills } = renderDashboard({
    cards: { month: MONTH, cards: [] },
  })

  const widget = page.getByRole('region', { name: 'Upcoming bills' })
  await expect.element(widget.getByText('Rent')).toBeVisible()
  await expect.element(widget.getByText(/In 3 days/)).toBeVisible()
  await expect.element(page.getByText('₹25,000.00').first()).toBeVisible()

  await widget.getByRole('button', { name: /See all on the calendar/ }).click()
  expect(onSeeAllBills).toHaveBeenCalledTimes(1)
})

test('Phase 6: the budget strip shows per-category progress and links out', async () => {
  const { onSeeAllBudgets } = renderDashboard()

  const strip = page.getByRole('region', { name: 'Budgets for June 2026' })
  await expect.element(strip.getByText('Groceries')).toBeVisible()
  await expect.element(strip.getByText('₹4,000.00')).toBeVisible()
  await expect.element(strip.getByText('₹5,000.00')).toBeVisible()
  await expect
    .element(strip.getByRole('progressbar', { name: 'Groceries: Warning' }))
    .toBeVisible()

  await strip.getByRole('button', { name: 'Manage budgets' }).click()
  expect(onSeeAllBudgets).toHaveBeenCalledTimes(1)
})

test('FIN-02: the strip labels a budget paid exactly to its limit At limit — never Over', async () => {
  const { container } = renderDashboard({
    budgets: {
      month: MONTH,
      budgets: [
        {
          ...budgetsFixture.budgets[0]!,
          id: 'budget-at-limit',
          spentMinor: 500_000, // exactly 100 %
          remainingMinor: 0,
          status: 'at_limit',
          reason: 'Fully used — ₹5,000.00 of ₹5,000.00. Anything more is over.',
        },
      ],
      unbudgeted: [],
      coverage: [],
    },
  })

  const strip = page.getByRole('region', { name: 'Budgets for June 2026' })
  await expect
    .element(strip.getByRole('progressbar', { name: 'Groceries: At limit' }))
    .toBeVisible()
  // Informational colour, not the overrun's red.
  expect(container.querySelector('progress.progress-info')).not.toBeNull()
  expect(container.querySelector('progress.progress-error')).toBeNull()
  await expect
    .element(strip.getByText('Over', { exact: true }))
    .not.toBeInTheDocument()
})

test('BUD-01: the strip says when a rollover fraction includes carried-in allowance', async () => {
  renderDashboard({
    budgets: {
      month: MONTH,
      budgets: [
        {
          ...budgetsFixture.budgets[0]!,
          id: 'budget-rollover',
          periodKind: 'rollover',
          baseMinor: 500_000,
          carryInMinor: 1_000_000,
          budgetMinor: 1_500_000,
          spentMinor: 1_090_000,
          remainingMinor: 410_000,
          status: 'ok',
          carriesOutMinor: 410_000,
          annualMonthsElapsed: null,
          monthlyFundingMinor: null,
          reason:
            '₹4,100.00 left of the ₹15,000.00 allowance (₹10,000.00 carried in).',
        },
      ],
      unbudgeted: [],
      coverage: [],
    },
  })

  const strip = page.getByRole('region', { name: 'Budgets for June 2026' })
  await expect
    .element(strip.getByText('includes ₹10,000.00 carried in'))
    .toBeVisible()
  await expect.element(strip.getByText('year to date')).not.toBeInTheDocument()
})

test('BUD-01: the strip frames an annual budget as year to date', async () => {
  renderDashboard({
    budgets: {
      month: MONTH,
      budgets: [
        {
          ...budgetsFixture.budgets[0]!,
          id: 'budget-annual',
          periodKind: 'annual',
          baseMinor: 6_000_000,
          carryInMinor: 0,
          budgetMinor: 6_000_000,
          spentMinor: 1_200_000, // year to date
          remainingMinor: 4_800_000,
          status: 'ok',
          carriesOutMinor: null,
          annualMonthsElapsed: 3,
          monthlyFundingMinor: 500_000,
          reason:
            '₹48,000.00 left of the ₹60,000.00 annual budget (year to date).',
        },
      ],
      unbudgeted: [],
      coverage: [],
    },
  })

  const strip = page.getByRole('region', { name: 'Budgets for June 2026' })
  await expect.element(strip.getByText('year to date')).toBeVisible()
  await expect.element(strip.getByText(/carried in/)).not.toBeInTheDocument()
})

test('BUD-01: a monthly budget keeps the bare strip line — no period framing', async () => {
  renderDashboard()

  const strip = page.getByRole('region', { name: 'Budgets for June 2026' })
  await expect
    .element(strip.getByRole('progressbar', { name: 'Groceries: Warning' }))
    .toBeVisible()
  await expect.element(strip.getByText(/carried in/)).not.toBeInTheDocument()
  await expect.element(strip.getByText('year to date')).not.toBeInTheDocument()
})

test('Phase 6: the goals widget shows active goals and links out', async () => {
  const { onSeeAllGoals } = renderDashboard()

  const widget = page.getByRole('region', { name: 'Savings goals' })
  await expect.element(widget.getByText('Japan trip')).toBeVisible()
  await expect.element(widget.getByText('₹3,00,000.00')).toBeVisible()
  await expect
    .element(
      widget.getByRole('progressbar', { name: 'Progress for Japan trip' }),
    )
    .toBeVisible()

  await widget.getByRole('button', { name: 'See all goals' }).click()
  expect(onSeeAllGoals).toHaveBeenCalledTimes(1)
})

test('Phase 6: with no budgets or goals the widgets stay hidden', async () => {
  renderDashboard({
    budgets: { month: MONTH, budgets: [], unbudgeted: [], coverage: [] },
    goals: [],
  })

  await expect
    .element(page.getByRole('region', { name: /Budgets for/ }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('region', { name: 'Savings goals' }))
    .not.toBeInTheDocument()
})

test('shows cash flow and opens review even when no income or spending is recorded', async () => {
  const { onOpenTransactions } = renderDashboard({
    dashboard: {
      ...emptyDashboardFixture,
      cashFlow: [
        { currency: 'INR', amountMinor: -100_000, unknownExpenseCount: 1 },
      ],
    },
  })
  const cashFlow = page.getByRole('region', { name: 'Cash & Bank flow' })
  await expect.element(cashFlow.getByText('Incomplete')).toBeVisible()
  await expect.element(cashFlow.getByText(/1 unassigned/)).toBeVisible()
  await cashFlow
    .getByRole('button', { name: 'Review unassigned expenses' })
    .click()
  expect(onOpenTransactions).toHaveBeenCalledWith(MONTH, 'unknown')
})

test('keeps signed refunds visible when fixed and variable cancel out', async () => {
  renderDashboard({
    dashboard: {
      ...dashboardFixture,
      fixedVsVariable: { fixed: INR(50_000), variable: INR(-50_000) },
      categories: {
        ...dashboardFixture.categories,
        other: INR(-50_000),
      },
    },
  })
  const split = page.getByRole('region', { name: 'Fixed vs variable spending' })
  await expect
    .element(split.getByText('₹500.00', { exact: true }))
    .toBeVisible()
  await expect
    .element(split.getByText('-₹500.00', { exact: true }))
    .toBeVisible()
  const categories = page.getByRole('table', { name: /Spending by category/ })
  await expect
    .element(categories.getByText('-₹500.00', { exact: true }))
    .toBeInTheDocument()
})

test('investment-only month links to contributions and explains savings', async () => {
  const { onOpenTransactions } = renderDashboard({
    dashboard: {
      ...emptyDashboardFixture,
      investmentReporting: true,
      investments: INR(500_000),
    },
  })
  await expect.element(page.getByText(/Included in savings/)).toBeVisible()
  await page.getByRole('button', { name: 'View investments' }).click()
  expect(onOpenTransactions).toHaveBeenCalledWith(
    MONTH,
    undefined,
    'investment',
  )
})
