import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { CategoryDto } from '../../src/features/categories/schema'
import { budgetReason } from '../../src/features/budgets/status'
import { BudgetsPage } from '../../src/features/budgets/components/budgets-page'
import { budgetsKeys } from '../../src/features/budgets/client/queries'
import type {
  BudgetCoverage,
  BudgetMonth,
  BudgetProgress,
} from '../../src/features/budgets/schema'
import {
  listBudgetsForMonth,
  removeBudget,
  setBudget,
} from '../../src/features/budgets/server/functions'
import { listCategories } from '../../src/features/categories/server/functions'

// Keep the Start server graph out of the browser bundle under test (the
// queries read fixtures seeded into the cache; the mocked server functions
// only answer for unseeded keys or mutations).
vi.mock('../../src/features/budgets/server/functions', () => ({
  listBudgetTrash: vi.fn(),
  restoreBudget: vi.fn(),
  purgeBudget: vi.fn(),
  listBudgetsForMonth: vi.fn(),
  listBudgetRevisions: vi.fn(),
  setBudget: vi.fn(),
  removeBudget: vi.fn(),
}))
vi.mock('../../src/features/categories/server/functions', () => ({
  listCategories: vi.fn(),
}))

// The browser-mode tests run without the app stylesheet: keep dialogs
// statically positioned so growing content never shifts under the pointer
// (the same approximation the transaction-dialog tests use).
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

const reporting = vi.hoisted(() => vi.fn(() => false))
vi.mock('../../src/hooks/use-investment-reporting', () => ({
  useInvestmentReporting: reporting,
}))
afterEach(() => {
  reporting.mockReturnValue(false)
  cleanup()
})

const USER = 'user-1'
const TODAY = '2026-06-15'
const MONTH = '2026-06'
const GROCERIES = '11111111-1111-4111-8111-111111111111'
const TRANSPORT = '22222222-2222-4222-8222-222222222222'
const EATING_OUT = '33333333-3333-4333-8333-333333333333'

const expenseCategories: CategoryDto[] = [
  {
    id: GROCERIES,
    name: 'Groceries',
    kind: 'expense',
    icon: 'shopping-cart',
    color: '#22c55e',
    sortOrder: 1,
    isFixed: false,
    isArchived: false,
    isSeed: true,
    isInvestment: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: TRANSPORT,
    name: 'Transport',
    kind: 'expense',
    icon: 'bus',
    color: '#0ea5e9',
    sortOrder: 2,
    isFixed: false,
    isArchived: false,
    isSeed: true,
    isInvestment: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
]

type BudgetFields = Pick<
  BudgetProgress,
  | 'id'
  | 'categoryId'
  | 'categoryName'
  | 'status'
  | 'spentMinor'
  | 'remainingMinor'
> &
  Partial<Pick<BudgetProgress, 'categoryIsFixed'>>

const budgetRow = (partial: BudgetFields): BudgetProgress => {
  const budgetMinor = 500_000
  const categoryIsFixed = partial.categoryIsFixed ?? false
  return {
    categoryColor: '#22c55e',
    categoryIcon: 'shopping-cart',
    currency: 'INR',
    budgetMinor,
    effectiveFrom: `${MONTH}-01`,
    ...partial,
    // The server composes the reason from these same fields (status.ts);
    // the fixture uses that function so the page is never re-deriving it.
    categoryIsFixed,
    reason: budgetReason(
      partial.spentMinor,
      budgetMinor,
      'INR',
      categoryIsFixed,
    ),
  }
}

// Boundary fixtures (task 6.2 test requirements): the STATUS travels on
// the DTO — these rows verify the UI renders exactly the boundary states
// the server's integer-exact rules produce.
const okBudget = budgetRow({
  id: 'budget-ok',
  categoryId: GROCERIES,
  categoryName: 'Groceries',
  status: 'ok',
  spentMinor: 300_000, // 60 % — below the 80 % line
  remainingMinor: 200_000,
})
const warningBudget = budgetRow({
  id: 'budget-warning',
  categoryId: TRANSPORT,
  categoryName: 'Transport',
  status: 'warning',
  spentMinor: 400_000, // exactly 80 % — IS a warning
  remainingMinor: 100_000,
})
const atLimitFields = {
  id: 'budget-at-limit',
  categoryId: GROCERIES,
  categoryName: 'Groceries',
  status: 'at_limit', // exactly 100 % — at its limit, NOT over
  spentMinor: 500_000,
  remainingMinor: 0,
} as const
const atLimitBudget = budgetRow(atLimitFields)
/** The same at-limit spend on a category marked fixed (AC2.7). */
const fixedAtLimitBudget = budgetRow({
  ...atLimitFields,
  categoryIsFixed: true,
})
const overBudget = budgetRow({
  id: 'budget-over',
  categoryId: GROCERIES,
  categoryName: 'Groceries',
  status: 'over',
  spentMinor: 600_000, // 120 % — a real overrun
  remainingMinor: -100_000,
})

/** The roadmap's December coverage: 79.66 % of ₹53,583.05 is budgeted. */
const coverage: BudgetCoverage[] = [
  {
    currency: 'INR',
    budgetedMinor: 42_68_305,
    unbudgetedMinor: 10_90_000,
    coveredPercent: 42_68_305 / 53_58_305,
  },
]

const unbudgeted: BudgetMonth['unbudgeted'] = [
  {
    categoryId: EATING_OUT,
    categoryName: 'Eating out',
    categoryColor: '#f97316',
    categoryIcon: 'utensils',
    currency: 'INR',
    spentMinor: 120_000,
  },
]

function renderBudgets(options?: {
  budgets?: BudgetProgress[]
  categories?: CategoryDto[]
  unbudgeted?: BudgetMonth['unbudgeted']
  coverage?: BudgetCoverage[]
  month?: string
  /** Leave the month view unseeded (error / loading paths). */
  omit?: boolean
}) {
  const month = options?.month ?? MONTH
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const invalidateSpy = vi.spyOn(client, 'invalidateQueries')
  vi.mocked(listCategories).mockResolvedValue(
    options?.categories ?? expenseCategories,
  )
  if (!options?.omit) {
    client.setQueryData(budgetsKeys.month(USER, month), {
      month,
      budgets: options?.budgets ?? [okBudget],
      unbudgeted: options?.unbudgeted ?? [],
      coverage: options?.coverage ?? [],
    } satisfies BudgetMonth)
  }

  const onMonthChange = vi.fn()
  const { container } = render(
    <QueryClientProvider client={client}>
      <BudgetsPage
        userId={USER}
        today={TODAY}
        month={month}
        onMonthChange={onMonthChange}
      />
    </QueryClientProvider>,
  )
  return { container, invalidateSpy, onMonthChange }
}

test('AC8.2: an ok budget shows success styling with spent, budget and remaining', async () => {
  const { container } = renderBudgets({ budgets: [okBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect.element(card.getByText('OK', { exact: true })).toBeVisible()
  expect(
    container.querySelector('article[data-status="ok"] progress')!.className,
  ).toContain('progress-success')
  // Match the full visible sentences — the closed edit dialog's hidden
  // defaults carry the same bare amounts.
  await expect
    .element(card.getByText(/Spent ₹3,000\.00 of ₹5,000\.00/))
    .toBeVisible()
  await expect.element(card.getByText(/₹2,000\.00 left/)).toBeVisible()
})

test('AC8.2: exactly 80 % renders the warning state (DTO-driven)', async () => {
  const { container } = renderBudgets({ budgets: [warningBudget] })

  expect(
    container.querySelector('article[data-status="warning"] progress')!
      .className,
  ).toContain('progress-warning')
  const card = page.getByRole('article', { name: 'Transport' })
  await expect.element(card.getByText('Warning', { exact: true })).toBeVisible()
  await expect.element(card.getByText('₹1,000.00')).toBeVisible()
})

test('AC8.2: exactly 100 % renders the at-limit state — informational, never over (DTO-driven)', async () => {
  const { container } = renderBudgets({ budgets: [atLimitBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(card.getByText('At limit', { exact: true }))
    .toBeVisible()
  await expect
    .element(card.getByText('Fully used — nothing over'))
    .toBeVisible()
  await expect
    .element(card.getByText(/Spent ₹5,000\.00 of ₹5,000\.00/))
    .toBeVisible()
  // The server's reason is printed under the amounts.
  await expect
    .element(
      card.getByText(
        'Fully used — ₹5,000.00 of ₹5,000.00. Anything more is over.',
      ),
    )
    .toBeVisible()
  expect(
    container.querySelector('article[data-status="at_limit"] progress')!
      .className,
  ).toContain('progress-info')
  // Not an overrun: no red tint, no "Over" badge, no "Over by".
  expect(
    container.querySelector('article[data-status="at_limit"]')!.className,
  ).not.toContain('border-error')
  await expect
    .element(card.getByText('Over', { exact: true }))
    .not.toBeInTheDocument()
  await expect.element(card.getByText(/Over by/)).not.toBeInTheDocument()
})

test('AC8.4: a fixed commitment paid exactly to its limit reads Paid in full', async () => {
  renderBudgets({ budgets: [fixedAtLimitBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(card.getByText('Paid in full', { exact: true }))
    .toBeVisible()
  await expect
    .element(card.getByText('At limit', { exact: true }))
    .not.toBeInTheDocument()
  await expect
    .element(
      card.getByText(
        'Paid in full — exactly the ₹5,000.00 planned. Not an overrun.',
      ),
    )
    .toBeVisible()
})

test('a warning card prints the reason: the 80 % line the state rests on', async () => {
  renderBudgets({ budgets: [warningBudget] })

  const card = page.getByRole('article', { name: 'Transport' })
  // The amount line keeps its tail, and the reason line follows it.
  await expect.element(card.getByText(/^₹1,000\.00 left$/)).toBeVisible()
  await expect
    .element(card.getByText('₹1,000.00 left of ₹5,000.00 — 80 % or more used.'))
    .toBeVisible()
})

test('an ok card does not repeat its amounts as a reason', async () => {
  renderBudgets({ budgets: [okBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect.element(card.getByText(/₹2,000\.00 left/)).toBeVisible()
  await expect.element(card.getByText(/left of/)).not.toBeInTheDocument()
})

test('an over card does not repeat its overrun as a reason', async () => {
  renderBudgets({ budgets: [overBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect.element(card.getByText('Over by ₹1,000.00')).toBeVisible()
  await expect.element(card.getByText(/over the/)).not.toBeInTheDocument()
})

test("AC8.5: the page states how much of the month's spending has a budget, and what budgets never count", async () => {
  renderBudgets({ coverage })

  await expect
    .element(page.getByText(/Budgets cover 79\.7% of this month's spending/))
    .toBeVisible()
  await expect.element(page.getByText(/₹42,683\.05/)).toBeVisible()
  await expect.element(page.getByText(/of ₹53,583\.05/)).toBeVisible()
  await expect
    .element(page.getByText(/₹10,900\.00 has no budget/))
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        'Budgets track consumption only. Investment contributions and card repayments are never counted.',
      ),
    )
    .toBeVisible()
})

test('AC8.5: a month with no share to report prints no coverage line, only the rule', async () => {
  renderBudgets({
    coverage: [
      {
        currency: 'INR',
        budgetedMinor: 0,
        unbudgetedMinor: 0,
        coveredPercent: null,
      },
    ],
  })
  await expect.element(page.getByText(/Budgets cover/)).not.toBeInTheDocument()
  await expect
    .element(page.getByText(/Budgets track consumption only/))
    .toBeVisible()
})

test('AC8.5: a fully covered month ends at the share — no "₹0.00 has no budget"', async () => {
  renderBudgets({
    coverage: [
      {
        currency: 'INR',
        budgetedMinor: 25_000,
        unbudgetedMinor: 0,
        coveredPercent: 1,
      },
    ],
  })

  await expect
    .element(
      page.getByText(
        /Budgets cover 100\.0% of this month's spending \(₹250\.00 of ₹250\.00\)\./,
      ),
    )
    .toBeVisible()
  await expect.element(page.getByText(/has no budget/)).not.toBeInTheDocument()
})

test('AC8.2: an overspent budget shows the over amount in the error colour', async () => {
  const { container } = renderBudgets({ budgets: [overBudget] })

  expect(
    container.querySelector('article[data-status="over"] progress')!.className,
  ).toContain('progress-error')
  const card = page.getByRole('article', { name: 'Groceries' })
  await expect.element(card.getByText('Over', { exact: true })).toBeVisible()
  await expect.element(card.getByText('Over by ₹1,000.00')).toBeVisible()
})

test('AC8.5: the unbudgeted one-click set saves the raw amount and invalidates budgets', async () => {
  const { invalidateSpy } = renderBudgets({ unbudgeted })
  vi.mocked(setBudget).mockResolvedValue({
    id: 'budget-new',
    categoryId: EATING_OUT,
    amountMinor: 200_000,
    currency: 'INR',
    effectiveFrom: `${MONTH}-01`,
    archivedAt: null,
    createdAt: '2026-06-15T00:00:00.000Z',
    updatedAt: '2026-06-15T00:00:00.000Z',
  })

  const row = page.getByRole('article', { name: 'Eating out' })
  await expect.element(row.getByText('Spent so far ₹1,200.00')).toBeVisible()
  await row
    .getByRole('textbox', { name: 'Monthly budget for Eating out' })
    .fill('2,000')
  await row.getByRole('button', { name: 'Set budget' }).click()

  expect(setBudget).toHaveBeenCalledWith({
    data: {
      categoryId: EATING_OUT,
      amount: '2,000', // the RAW string — the server parses it
      month: MONTH,
    },
  })
  const invalidated = invalidateSpy.mock.calls.map((call) => call[0]?.queryKey)
  expect(invalidated).toContainEqual(budgetsKeys.root(USER))
  await expect
    .element(page.getByText('Budget saved for Eating out.'))
    .toBeVisible()
})

test('AC8.5: the one-click set reports contract messages and never calls the server', async () => {
  renderBudgets({ unbudgeted })

  const row = page.getByRole('article', { name: 'Eating out' })
  await row
    .getByRole('textbox', { name: 'Monthly budget for Eating out' })
    .fill('abc')
  await row.getByRole('button', { name: 'Set budget' }).click()
  await expect
    .element(page.getByText('Enter a number, like 1,250.50.'))
    .toBeVisible()
  expect(setBudget).not.toHaveBeenCalled()

  await row
    .getByRole('textbox', { name: 'Monthly budget for Eating out' })
    .fill('')
  await row.getByRole('button', { name: 'Set budget' }).click()
  await expect.element(page.getByText('Enter an amount.')).toBeVisible()
  expect(setBudget).not.toHaveBeenCalled()
})

test('AC8.1: remove asks for confirmation and reports the removal', async () => {
  renderBudgets({ budgets: [warningBudget] })
  vi.mocked(removeBudget).mockResolvedValue({
    categoryId: TRANSPORT,
    removed: 1,
  })

  await page.getByRole('button', { name: 'Remove Transport budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Remove budget' })
  await expect.element(dialog).toBeVisible()
  await expect
    .element(dialog.getByText(/Remove the budget for “Transport”/))
    .toBeVisible()

  await dialog.getByRole('button', { name: 'Remove budget' }).click()
  expect(removeBudget).toHaveBeenCalledWith({
    data: { categoryId: TRANSPORT },
  })
  await expect
    .element(page.getByText('Removed the budget for Transport.'))
    .toBeVisible()
})

test('AC8.1: the set-budget dialog saves against the viewed month', async () => {
  renderBudgets({ budgets: [okBudget] })
  vi.mocked(setBudget).mockResolvedValue({
    id: 'budget-new',
    categoryId: GROCERIES,
    amountMinor: 500_000,
    currency: 'INR',
    effectiveFrom: `${MONTH}-01`,
    archivedAt: null,
    createdAt: '2026-06-15T00:00:00.000Z',
    updatedAt: '2026-06-15T00:00:00.000Z',
  })

  await page.getByRole('button', { name: 'Set budget' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await expect.element(dialog).toBeVisible()
  await expect
    .element(dialog.getByText(/Monthly limit for June 2026/))
    .toBeVisible()

  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('5000')
  await expect.element(dialog.getByText(/Sets a limit of/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Save budget' }).click()

  expect(setBudget).toHaveBeenCalledWith({
    data: { categoryId: GROCERIES, amount: '5000', month: MONTH },
  })
  await expect
    .element(page.getByText('Budget saved for Groceries.'))
    .toBeVisible()
})

test('AC8.6: with no budgets and no unbudgeted spending the page shows the empty state', async () => {
  renderBudgets({ budgets: [], unbudgeted: [] })

  await expect
    .element(page.getByRole('heading', { name: 'No budgets for June 2026' }))
    .toBeVisible()
})

test('a failed load shows an alert with Try again, never a blank page', async () => {
  vi.mocked(listBudgetsForMonth).mockRejectedValue(
    new Response(null, { status: 500 }),
  )
  renderBudgets({ omit: true })

  await expect
    .element(page.getByText('Could not load the budgets.'))
    .toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  expect(listBudgetsForMonth).toHaveBeenCalled()
})

test('loading shows skeletons instead of a blank page', async () => {
  vi.mocked(listBudgetsForMonth).mockReturnValue(
    new Promise<BudgetMonth>(() => {}),
  )
  const { container } = renderBudgets({ omit: true })

  await expect.element(page.getByText('Loading budgets…')).toBeVisible()
  expect(container.querySelector('.skeleton')).not.toBeNull()
})

test('AC8.3: past months hide the set/edit affordances and disable the inline set', async () => {
  renderBudgets({
    month: '2026-05',
    budgets: [okBudget],
    unbudgeted,
  })

  await expect
    .element(
      page.getByText(/budgets can only be set or changed from June 2026/),
    )
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Set budget' }).first())
    .toHaveAttribute('aria-disabled', 'true')
  // No per-row Edit triggers in a read-only month.
  await expect
    .element(page.getByRole('button', { name: 'Edit Groceries budget' }))
    .not.toBeInTheDocument()
  await expect
    .element(
      page.getByRole('textbox', { name: 'Monthly budget for Eating out' }),
    )
    .toBeDisabled()
})

test('an investment category can have its old spending limit removed but cannot get a new limit', async () => {
  reporting.mockReturnValue(true)
  renderBudgets({
    categories: expenseCategories.map((category) => ({
      ...category,
      isInvestment: category.id === GROCERIES,
    })),
  })
  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(card.getByRole('button', { name: 'Remove Groceries budget' }))
    .toBeVisible()
  await expect
    .element(card.getByRole('button', { name: 'Edit Groceries budget' }))
    .not.toBeInTheDocument()
  await page.getByRole('button', { name: 'Set budget', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect
    .element(dialog.getByRole('option', { name: 'Transport' }))
    .toBeInTheDocument()
  await expect
    .element(dialog.getByRole('option', { name: 'Groceries' }))
    .not.toBeInTheDocument()
})
