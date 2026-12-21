import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { RecurringRuleDto } from '../../src/features/recurring/schema'
import { RecurringPage } from '../../src/features/recurring/components/recurring-page'
import {
  recurringKeys,
  upcomingKeys,
} from '../../src/features/recurring/client/queries'
import {
  calendarSearchSchema,
  recurringSearchSchema,
} from '../../src/features/recurring/client/search'

// The page module transitively imports server-function chains (and through
// them the Start server graph); these tests exercise the cached-query UI,
// so the RPC layer is mocked out and never loads.
vi.mock('../../src/features/payment-cards/server/functions', () => ({
  listPaymentCards: vi.fn().mockResolvedValue({
    asOf: '2026-06-15',
    items: [],
    nextCursor: null,
    entryEnabled: false,
  }),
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

const T = '2026-06-15T10:30:00.000Z'
const USER = 'user-1'
const TODAY = '2026-06-15'

function ruleRow(partial: Partial<RecurringRuleDto>): RecurringRuleDto {
  return {
    id: 'rule-1',
    kind: 'expense',
    title: 'Rent',
    notes: null,
    amountMinor: 250000,
    currency: 'INR',
    categoryId: '11111111-1111-4111-8111-111111111111',
    categoryName: 'Rent',
    frequency: 'monthly',
    startDate: '2026-01-31',
    endDate: null,
    status: 'active',
    pausedOn: null,
    cancelledOn: null,
    nextDueDate: '2026-06-30',
    yearlyCostMinor: 3000000,
    isInvestment: false,
    occurrenceCount: 0,
    createdAt: T,
    updatedAt: T,
    ...partial,
  }
}

function renderPage(
  props: Partial<Parameters<typeof RecurringPage>[0]> = {},
  seed?: RecurringRuleDto[],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (seed) {
    // Seed with the exact key the page computes for the "every status" list.
    client.setQueryData(
      recurringKeys.list(USER, {
        status: props.status,
        investmentsOnly: props.investmentsOnly,
      }),
      {
        items: seed,
        total: seed.length,
      },
    )
  }
  const onStatusChange = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <RecurringPage
        userId={USER}
        today={TODAY}
        status={props.status}
        investmentsOnly={props.investmentsOnly}
        onInvestmentsChange={props.onInvestmentsChange}
        onStatusChange={props.onStatusChange ?? onStatusChange}
        onDraftConsumed={props.onDraftConsumed ?? vi.fn()}
        onOpenRuleConsumed={props.onOpenRuleConsumed ?? vi.fn()}
        draftTransactionId={props.draftTransactionId}
        openRuleId={props.openRuleId}
      />
    </QueryClientProvider>,
  )
  return { onStatusChange, client }
}

test('the URL status contract parses, catches garbage, and defaults to every status', () => {
  expect(recurringSearchSchema.parse({ status: 'paused' })).toEqual({
    status: 'paused',
  })
  // The URL stays clean: unknown values degrade to the default.
  expect(recurringSearchSchema.parse({ status: 'bogus' })).toEqual({})
  expect(recurringSearchSchema.parse({})).toEqual({})
  expect(calendarSearchSchema.parse({ month: '2026-13' })).toEqual({})
  expect(calendarSearchSchema.parse({ month: '2026-02' })).toEqual({
    month: '2026-02',
  })
  // Calendar keys are stable with and without an explicit month.
  expect(upcomingKeys.bills(USER)).toEqual(['upcoming', USER, null])
})

test('the status tabs report the next filter to the URL owner', async () => {
  const { onStatusChange } = renderPage()

  await page.getByRole('tab', { name: 'Paused' }).click()
  expect(onStatusChange).toHaveBeenCalledWith('paused')

  await page.getByRole('tab', { name: 'Cancelled' }).click()
  expect(onStatusChange).toHaveBeenCalledWith('cancelled')

  await page.getByRole('tab', { name: 'All' }).click()
  expect(onStatusChange).toHaveBeenCalledWith(undefined)
})

test('a rule with posted transactions cannot be deleted — cancel instead', async () => {
  const posted = ruleRow({ id: 'rule-posted', occurrenceCount: 3 })
  const fresh = ruleRow({ id: 'rule-fresh', occurrenceCount: 0 })
  renderPage({}, [posted, fresh])

  // AC5.10: the DTO knows the count, so the hint is exact before any call.
  await expect
    .element(page.getByText(/cancel it instead of deleting it/))
    .toBeVisible()
  const postedDelete = page.getByRole('button', {
    name: 'Delete',
    exact: true,
  })
  // One delete is disabled (the posted rule), the other opens the confirm.
  const disabled = postedDelete
    .elements()
    .find((element) => (element as HTMLButtonElement).disabled)
  expect(disabled).toBeDefined()

  const confirmTrigger = page
    .getByRole('button', { name: 'Delete', exact: true })
    .elements()
    .find((element) => !(element as HTMLButtonElement).disabled)
  expect(confirmTrigger).toBeDefined()
  ;(confirmTrigger as HTMLButtonElement).click()
  await expect
    .element(page.getByRole('dialog', { name: 'Delete rule' }))
    .toBeVisible()
})

test('with no rules at all the page explains rules and points at the header CTA (AC6.5)', async () => {
  renderPage({}, [])

  await expect.element(page.getByText('No recurring rules yet')).toBeVisible()
  await expect
    .element(
      page.getByText(/A rule posts a real transaction on every due date/),
    )
    .toBeVisible()
  // Budgets precedent: the header action is the ONLY create trigger; the
  // empty state references it in copy instead of its own button.
  expect(
    await page.getByRole('button', { name: 'Create a rule' }).elements(),
  ).toHaveLength(1)
  await expect
    .element(
      page.getByRole('banner').getByRole('button', { name: 'Create a rule' }),
    )
    .toBeVisible()
  await expect
    .element(page.getByText(/Press Create a rule above/))
    .toBeVisible()
})

test('investment rules have a distinct badge and the filter is clearable', async () => {
  const onInvestmentsChange = vi.fn()
  const search = recurringSearchSchema.parse({
    status: 'active',
    investmentsOnly: true,
  })
  renderPage({ ...search, onInvestmentsChange }, [
    ruleRow({ isInvestment: true }),
  ])
  await expect
    .element(page.getByText('Investment', { exact: true }))
    .toBeVisible()
  await expect.element(page.getByText('Yearly contributions')).toBeVisible()
  await page.getByRole('checkbox', { name: 'Investments only' }).click()
  expect(onInvestmentsChange).toHaveBeenCalledWith(false)
})
