import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { UpcomingBills } from '../../src/features/recurring/schema'
import { CalendarPage } from '../../src/features/recurring/components/calendar-page'
import { upcomingKeys } from '../../src/features/recurring/client/queries'

// Same rationale as the recurring-page tests: keep the Start server graph
// out of the browser bundle under test.
vi.mock('../../src/features/recurring/server/functions', () => ({
  listRules: vi.fn(),
  getRule: vi.fn(),
  getRuleDraftFromTransaction: vi.fn(),
  getUpcomingBills: vi.fn(),
  createRule: vi.fn(),
  updateRule: vi.fn(),
  pauseRule: vi.fn(),
  resumeRule: vi.fn(),
  cancelRule: vi.fn(),
  deleteRule: vi.fn(),
}))
vi.mock('../../src/features/transactions/client/queries', () => ({
  invalidateTransactions: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../src/features/categories/client/queries', () => ({
  categoriesQuery: (userId: string, filters: unknown) => ({
    queryKey: ['categories', userId, filters],
    queryFn: () => Promise.resolve([]),
  }),
}))

afterEach(cleanup)

const USER = 'user-1'
const TODAY = '2026-06-15'
const MONTH = '2026-06'

const upcomingFixture: UpcomingBills = {
  today: TODAY,
  month: MONTH,
  items: [
    {
      ruleId: 'rule-rent',
      title: 'Rent',
      kind: 'expense',
      amountMinor: 250000,
      currency: 'INR',
      categoryName: 'Rent',
      categoryColor: '#8b5cf6',
      categoryIcon: 'house',
      dueDate: TODAY,
      daysUntil: 0,
      postsToday: true,
    },
    {
      ruleId: 'rule-gym',
      title: 'Gym',
      kind: 'expense',
      amountMinor: 150000,
      currency: 'INR',
      categoryName: 'Health',
      categoryColor: '#22c55e',
      categoryIcon: 'heart',
      dueDate: '2026-06-18',
      daysUntil: 3,
      postsToday: false,
    },
  ],
  next30DaysTotals: [{ currency: 'INR', amountMinor: 400000 }],
  monthGrid: {
    month: MONTH,
    days: [
      {
        date: TODAY,
        occurrences: [
          {
            ruleId: 'rule-rent',
            title: 'Rent',
            kind: 'expense',
            amountMinor: 250000,
            currency: 'INR',
          },
        ],
        totals: [{ currency: 'INR', amountMinor: 250000 }],
      },
    ],
    totals: [{ currency: 'INR', amountMinor: 250000 }],
  },
}

const emptyFixture: UpcomingBills = {
  today: TODAY,
  month: MONTH,
  items: [],
  next30DaysTotals: [],
  monthGrid: { month: MONTH, days: [], totals: [] },
}

function renderCalendar(data: UpcomingBills) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(upcomingKeys.bills(USER, MONTH), data)
  const onOpenRule = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <CalendarPage
        userId={USER}
        today={TODAY}
        month={MONTH}
        onMonthChange={vi.fn()}
        onOpenRule={onOpenRule}
      />
    </QueryClientProvider>,
  )
  return { onOpenRule }
}

test("bills due today carry the 'Posts today' badge; others count the days", async () => {
  renderCalendar(upcomingFixture)

  await expect.element(page.getByText('Posts today')).toBeVisible()
  await expect.element(page.getByText('In 3 days')).toBeVisible()
  // AC6.3: the period total over the 30-day window.
  await expect.element(page.getByText(/Total ₹4,000.00/)).toBeVisible()
})

test('a day cell lists its bills; tapping a bill opens its rule (AC6.4)', async () => {
  const { onOpenRule } = renderCalendar(upcomingFixture)

  const cell = page.getByRole('button', {
    name: /15 Jun 2026, today: 1 bill due/,
  })
  await expect.element(cell).toBeVisible()
  await cell.click()

  const dayDialog = page.getByRole('dialog', {
    name: `Bills on 15 Jun 2026`,
  })
  await expect.element(dayDialog).toBeVisible()

  await dayDialog.getByRole('button', { name: /Rent/ }).click()
  const peek = page.getByRole('dialog', { name: 'Rent' })
  await expect.element(peek).toBeVisible()

  await peek.getByRole('button', { name: 'Open in Recurring' }).click()
  expect(onOpenRule).toHaveBeenCalledWith('rule-rent')
})

test('with no active rules the calendar explains itself and offers a rule CTA (AC6.5)', async () => {
  renderCalendar(emptyFixture)

  await expect.element(page.getByText('No upcoming bills')).toBeVisible()
  await expect
    .element(page.getByText(/Rules that post transactions automatically/))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Create a rule' }).first())
    .toBeVisible()
})
