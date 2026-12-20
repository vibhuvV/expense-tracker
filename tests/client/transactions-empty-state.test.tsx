import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { TransactionsPage } from '../../src/features/transactions/components/transactions-page'
import { TransactionsEmptyState } from '../../src/features/transactions/components/transactions-empty-state'
import { transactionKeys } from '../../src/features/transactions/client/queries'

// The page module transitively imports the server-function chains; the RPC
// layer is mocked out so the Start server graph never loads (same pattern as
// the recurring-page tests).
vi.mock('../../src/features/payment-cards/server/functions', () => ({
  listPaymentCards: vi.fn().mockResolvedValue({
    asOf: '2026-06-15',
    items: [],
    nextCursor: null,
    entryEnabled: false,
  }),
}))

vi.mock('../../src/features/transactions/server/functions', () => ({
  getRecentSpending: vi.fn(async () => ({
    today: 0,
    lastSevenDays: 0,
    currency: 'INR',
  })),
  listTransactions: vi.fn(),
  listTrash: vi.fn(),
  listRevisions: vi.fn(),
  createTransaction: vi.fn(),
  updateTransaction: vi.fn(),
  softDeleteTransaction: vi.fn(),
}))
vi.mock('../../src/features/categories/client/queries', () => ({
  categoriesQuery: (userId: string, filters: unknown) => ({
    queryKey: ['categories', userId, filters],
    queryFn: () => Promise.resolve([]),
  }),
}))

afterEach(cleanup)

const USER = 'user-1'
const MONTH = '2026-03'

test.each([
  {
    kind: 'expense' as const,
    title: 'No expenses yet',
    bodyPart: 'add your first expense',
    button: 'Add your first expense',
  },
  {
    kind: 'income' as const,
    title: 'No income yet',
    bodyPart: 'add your first income',
    button: 'Add your first income',
  },
  {
    kind: undefined,
    title: 'No transactions yet',
    bodyPart: 'add your first transaction',
    button: 'Add your first transaction',
  },
])(
  'empty state names the $button filter and the month',
  async ({ kind, title, bodyPart, button }) => {
    const onAdd = vi.fn()
    render(<TransactionsEmptyState kind={kind} month={MONTH} onAdd={onAdd} />)

    await expect
      .element(page.getByRole('heading', { name: title }))
      .toBeVisible()
    // The list query is always month-scoped, so the copy names March.
    await expect
      .element(
        page.getByText(
          `Nothing recorded in March 2026 — ${bodyPart}, or pick another month.`,
        ),
      )
      .toBeVisible()

    await page.getByRole('button', { name: button }).click()
    // The CTA carries the filter so the dialog can preselect the kind.
    expect(onAdd).toHaveBeenCalledWith(kind)
  },
)

/**
 * Page-level wiring: an empty expense-filtered list shows the expense empty
 * state, and its button opens the quick-add dialog.
 */
function renderPage(kind: 'expense') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(
    transactionKeys.list(USER, { month: MONTH, kind, pageSize: 50 }),
    { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] },
  )
  render(
    <QueryClientProvider client={client}>
      <TransactionsPage
        userId={USER}
        today="2026-03-15"
        month={MONTH}
        filters={{ month: MONTH, kind, pageSize: 50 }}
        onMonthChange={vi.fn()}
        onKindChange={vi.fn()}
        onFiltersChange={vi.fn()}
        onClearFilters={vi.fn()}
      />
    </QueryClientProvider>,
  )
}

test('an empty expense month shows the expense empty state and opens quick-add', async () => {
  renderPage('expense')

  await expect
    .element(page.getByRole('heading', { name: 'No expenses yet' }))
    .toBeVisible()
  await page.getByRole('button', { name: 'Add your first expense' }).click()

  await expect
    .element(page.getByRole('dialog', { name: 'Add transaction' }))
    .toBeVisible()
  // The dialog preselects the URL's kind filter (owner UX rule).
  await expect
    .element(page.getByRole('radio', { name: /expense/i }))
    .toBeChecked()
})
