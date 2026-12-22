import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import type { CategoryDto } from '../../src/features/categories/schema'
import { budgetReason } from '../../src/features/budgets/status'
import { BudgetsPage } from '../../src/features/budgets/components/budgets-page'
import {
  budgetMonthOptions,
  budgetPreviewLine,
  defaultPeriodMonth,
  integerPercent,
  openingCarryVisible,
} from '../../src/features/budgets/client/period-form'
import { budgetsKeys } from '../../src/features/budgets/client/queries'
import { mulDivRound } from '../../src/lib/money'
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

/**
 * Every period field is REQUIRED here (BUD-01 task 4.7): assemble.ts always
 * puts them on the wire, so a fixture that omits one no longer mirrors what
 * the server sends. The type still declares them optional (schema.ts is the
 * wire's source of truth and is another wave's file) — this helper is the
 * tightened fixture the brief asks for.
 */
type BudgetFields = Pick<
  BudgetProgress,
  | 'id'
  | 'categoryId'
  | 'categoryName'
  | 'status'
  | 'spentMinor'
  | 'remainingMinor'
> &
  Partial<
    Pick<
      BudgetProgress,
      | 'categoryIsFixed'
      | 'budgetMinor'
      | 'periodKind'
      | 'baseMinor'
      | 'carryInMinor'
      | 'carriesOutMinor'
      | 'annualMonthsElapsed'
      | 'monthlyFundingMinor'
      | 'openingCarryMinor'
      | 'carryCapMinor'
    >
  >

const budgetRow = (partial: BudgetFields): BudgetProgress => {
  const periodKind = partial.periodKind ?? 'monthly'
  const baseMinor = partial.baseMinor ?? 500_000
  const carryInMinor = partial.carryInMinor ?? 0
  // The allowance (D7): monthly and annual → base; rollover → carry + base.
  const budgetMinor =
    partial.budgetMinor ??
    (periodKind === 'rollover' ? baseMinor + carryInMinor : baseMinor)
  const categoryIsFixed = partial.categoryIsFixed ?? false
  const period =
    periodKind === 'monthly' ? undefined : { periodKind, carryInMinor }
  return {
    categoryColor: '#22c55e',
    categoryIcon: 'shopping-cart',
    currency: 'INR',
    effectiveFrom: `${MONTH}-01`,
    ...partial,
    budgetMinor,
    baseMinor,
    carryInMinor,
    periodKind,
    openingCarryMinor: partial.openingCarryMinor ?? 0,
    carryCapMinor: partial.carryCapMinor ?? null,
    carriesOutMinor:
      partial.carriesOutMinor ??
      (periodKind === 'rollover'
        ? Math.max(0, budgetMinor - partial.spentMinor)
        : null),
    annualMonthsElapsed:
      partial.annualMonthsElapsed ??
      (periodKind === 'annual' ? Number(MONTH.slice(5, 7)) : null),
    monthlyFundingMinor:
      partial.monthlyFundingMinor ??
      (periodKind === 'annual' ? mulDivRound(baseMinor, 1, 12) : null),
    // The server composes the reason from these same fields (status.ts);
    // the fixture uses that function so the page is never re-deriving it.
    categoryIsFixed,
    reason: budgetReason(
      partial.spentMinor,
      budgetMinor,
      'INR',
      categoryIsFixed,
      period,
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

// BUD-01 period fixtures — the plan's readers table, in paise:
// base 5,000 + carry-in 10,000 = 15,000 allowance (the travel fixture).
const rolloverBudget = budgetRow({
  id: 'budget-rollover',
  categoryId: GROCERIES,
  categoryName: 'Groceries',
  status: 'ok',
  spentMinor: 1_090_000,
  remainingMinor: 410_000,
  periodKind: 'rollover',
  baseMinor: 500_000,
  carryInMinor: 1_000_000,
})
const rolloverOverBudget = budgetRow({
  id: 'budget-rollover-over',
  categoryId: GROCERIES,
  categoryName: 'Groceries',
  status: 'over',
  spentMinor: 1_599_182, // the plan's "first month over" figure
  remainingMinor: -99_182,
  periodKind: 'rollover',
  baseMinor: 500_000,
  carryInMinor: 1_000_000,
  carriesOutMinor: 0,
})
const rolloverCappedBudget = budgetRow({
  id: 'budget-rollover-capped',
  categoryId: GROCERIES,
  categoryName: 'Groceries',
  status: 'ok',
  spentMinor: 700_000,
  remainingMinor: 800_000,
  periodKind: 'rollover',
  baseMinor: 500_000,
  carryInMinor: 1_000_000,
  carriesOutMinor: 500_000, // a cap clips what flows on
  carryCapMinor: 500_000, // the stored knob the edit dialog prefills
})
const annualBudget = budgetRow({
  id: 'budget-annual',
  categoryId: GROCERIES,
  categoryName: 'Groceries',
  status: 'ok',
  spentMinor: 1_200_000, // YEAR TO DATE (D7)
  remainingMinor: 4_800_000,
  periodKind: 'annual',
  baseMinor: 6_000_000, // ₹60,000 for the year
  annualMonthsElapsed: 3,
  monthlyFundingMinor: 500_000, // about ₹5,000 a month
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

test('BUD-01: a rollover card breaks the allowance into its parts and points forward', async () => {
  renderBudgets({ budgets: [rolloverBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(
      card.getByText(
        /₹5,000\.00 this month \+ ₹10,000\.00 carried in = ₹15,000\.00 allowance/,
      ),
    )
    .toBeVisible()
  await expect
    .element(card.getByText(/Spent ₹10,900\.00 of ₹15,000\.00/))
    .toBeVisible()
  await expect
    .element(card.getByText(/₹4,100\.00 left · carries forward/))
    .toBeVisible()
  // The standing line (AC8.9) rides on every rollover card.
  await expect
    .element(
      card.getByText(
        'Carried allowance is permission to spend, not money set aside.',
      ),
    )
    .toBeVisible()
})

test('BUD-01: an over rollover card says nothing carries to next month', async () => {
  renderBudgets({ budgets: [rolloverOverBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(card.getByText(/₹991\.82 over — nothing carries to next month/))
    .toBeVisible()
  // The carry still broke the allowance down.
  await expect.element(card.getByText(/₹10,000\.00 carried in/)).toBeVisible()
})

test('BUD-01: a cap clipping the carry-out is named on the card', async () => {
  renderBudgets({ budgets: [rolloverCappedBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(
      card.getByText(/₹8,000\.00 left · ₹5,000\.00 carries forward \(capped\)/),
    )
    .toBeVisible()
})

test('BUD-01: an annual card shows year-to-date use, pace and the elapsed gap', async () => {
  renderBudgets({ budgets: [annualBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(
      card.getByText(
        /₹12,000\.00 of ₹60,000\.00 used this year · 3 of 12 months elapsed/,
      ),
    )
    .toBeVisible()
  await expect.element(card.getByText(/₹48,000\.00 left/)).toBeVisible()
  // Pace: the funding figure plus the used-versus-elapsed percentages,
  // display-rounded only — the status itself came from the server.
  await expect
    .element(
      card.getByText(
        /About ₹5,000\.00 a month · 20% used · 25% of the year elapsed/,
      ),
    )
    .toBeVisible()
  // No rollover copy on an annual card.
  await expect.element(card.getByText(/carried in/)).not.toBeInTheDocument()
  await expect
    .element(
      card.getByText(
        'Carried allowance is permission to spend, not money set aside.',
      ),
    )
    .not.toBeInTheDocument()
})

test('BUD-01: a future month is labelled projected', async () => {
  renderBudgets({ month: '2026-07', budgets: [rolloverBudget] })

  const card = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(card.getByText('Projected', { exact: true }))
    .toBeVisible()
  await expect
    .element(
      card.getByText('Projected — the allowance assumes no further spend.'),
    )
    .toBeVisible()

  cleanup()
  // The current month carries no such label.
  renderBudgets({ budgets: [rolloverBudget] })
  const currentCard = page.getByRole('article', { name: 'Groceries' })
  await expect
    .element(currentCard.getByText('Projected', { exact: true }))
    .not.toBeInTheDocument()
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
      periodKind: 'monthly', // the one-click set is the plain monthly budget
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

const setBudgetResolved = () =>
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

test('AC8.1: the set-budget dialog saves against the viewed month, monthly by default', async () => {
  renderBudgets({ budgets: [okBudget] })
  setBudgetResolved()

  await page.getByRole('button', { name: 'Set budget' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await expect.element(dialog).toBeVisible()
  // Monthly is the default period, with its one line of help; the carry
  // fields belong to rollover only and stay hidden.
  await expect
    .element(dialog.getByRole('radio', { name: /^Monthly/ }))
    .toBeChecked()
  await expect
    .element(dialog.getByText('Resets every month — what today’s budgets do.'))
    .toBeVisible()
  await expect
    .element(dialog.getByRole('textbox', { name: 'Opening carry-in' }))
    .not.toBeInTheDocument()
  await expect
    .element(
      dialog.getByRole('textbox', {
        name: 'Cap on carried allowance (optional)',
      }),
    )
    .not.toBeInTheDocument()

  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  await dialog.getByRole('textbox', { name: 'Monthly limit' }).fill('5000')
  await expect
    .element(
      dialog.getByText(
        'From June 2026: ₹5,000.00 a month = ₹5,000.00 allowance.',
      ),
    )
    .toBeVisible()
  await dialog.getByRole('button', { name: 'Save budget' }).click()

  expect(setBudget).toHaveBeenCalledWith({
    data: {
      categoryId: GROCERIES,
      amount: '5000',
      month: MONTH,
      periodKind: 'monthly',
    },
  })
  await expect
    .element(page.getByText('Budget saved for Groceries.'))
    .toBeVisible()
})

test('BUD-01: switching to rollover defaults to July, shows the carry fields, and sends them', async () => {
  renderBudgets({ budgets: [okBudget] })
  setBudgetResolved()

  await page.getByRole('button', { name: 'Set budget' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await dialog.getByRole('radio', { name: /Carry forward/ }).click()

  // D5: a period switch applies from the NEXT month; the labelled select
  // carries the choice ("July 2026" among its options).
  const month = dialog.getByRole('combobox', { name: 'Applies from' })
  await expect.element(month).toHaveValue('2026-07')
  expect(
    [...(month.element() as HTMLSelectElement).querySelectorAll('option')].map(
      (option) => option.textContent,
    ),
  ).toContain('July 2026')
  await expect
    .element(
      dialog.getByText(
        'Unused allowance this budget starts with — only for the first month of a carry-forward run.',
      ),
    )
    .toBeVisible()

  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('5000')
  // The UNTOUCHED carry field ('0') must still produce the preview — the
  // common case is a new rollover budget with no carry typed yet.
  await expect
    .element(
      dialog.getByText(
        'From July 2026: ₹5,000.00 a month + ₹0.00 carried in = ₹5,000.00 allowance.',
      ),
    )
    .toBeVisible()
  await dialog.getByRole('textbox', { name: 'Opening carry-in' }).fill('2000')
  await expect
    .element(
      dialog.getByText(
        'From July 2026: ₹5,000.00 a month + ₹2,000.00 carried in = ₹7,000.00 allowance.',
      ),
    )
    .toBeVisible()
  await dialog.getByRole('button', { name: 'Save budget' }).click()

  // An untouched, empty cap is omitted — the server inherits — while the
  // typed opening carry travels as the RAW string.
  expect(setBudget).toHaveBeenCalledWith({
    data: {
      categoryId: GROCERIES,
      amount: '5000',
      month: '2026-07',
      periodKind: 'rollover',
      openingCarry: '2000',
    },
  })
  await expect
    .element(page.getByText('Budget saved for Groceries.'))
    .toBeVisible()
})

test('BUD-01: switching to annual defaults to next January and previews the funding figure', async () => {
  renderBudgets({ budgets: [okBudget] })
  setBudgetResolved()

  await page.getByRole('button', { name: 'Set budget' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await dialog.getByRole('radio', { name: /^Annual/ }).click()

  // D6/AC8.8: next January (choosing the current year is deliberate); the
  // carry fields belong to rollover only.
  await expect
    .element(dialog.getByRole('combobox', { name: 'Applies from' }))
    .toHaveValue('2027-01')
  await expect
    .element(dialog.getByRole('textbox', { name: 'Opening carry-in' }))
    .not.toBeInTheDocument()
  await expect
    .element(
      dialog.getByRole('textbox', {
        name: 'Cap on carried allowance (optional)',
      }),
    )
    .not.toBeInTheDocument()

  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  await dialog.getByRole('textbox', { name: 'Annual limit' }).fill('60000')
  await expect
    .element(
      dialog.getByText(
        'From January 2027: ₹60,000.00 for the year — about ₹5,000.00 a month.',
      ),
    )
    .toBeVisible()
  await dialog.getByRole('button', { name: 'Save budget' }).click()

  expect(setBudget).toHaveBeenCalledWith({
    data: {
      categoryId: GROCERIES,
      amount: '60000',
      month: '2027-01',
      periodKind: 'annual',
    },
  })
})

test('BUD-01: a cap is sent on a rollover budget', async () => {
  renderBudgets({ budgets: [okBudget] })
  setBudgetResolved()

  await page.getByRole('button', { name: 'Set budget' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await dialog.getByRole('radio', { name: /Carry forward/ }).click()
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('5000')
  await dialog
    .getByRole('textbox', { name: 'Cap on carried allowance (optional)' })
    .fill('10000')
  await dialog.getByRole('button', { name: 'Save budget' }).click()

  expect(setBudget).toHaveBeenCalledWith({
    data: {
      categoryId: GROCERIES,
      amount: '5000',
      month: '2026-07',
      periodKind: 'rollover',
      carryCap: '10000',
    },
  })
})

test('BUD-01: a server refusal on the opening carry lands next to the field', async () => {
  renderBudgets({ budgets: [okBudget] })
  const message =
    'An opening carry is only for the first month of a carry-forward run.'
  vi.mocked(setBudget).mockRejectedValue(
    Response.json(
      {
        code: 'VALIDATION',
        message,
        requestId: 'test-request',
        fieldErrors: { openingCarry: message },
      },
      { status: 422 },
    ),
  )

  await page.getByRole('button', { name: 'Set budget' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Set budget' })
  await dialog.getByRole('radio', { name: /Carry forward/ }).click()
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('5000')
  await dialog.getByRole('textbox', { name: 'Opening carry-in' }).fill('8000')
  await dialog.getByRole('button', { name: 'Save budget' }).click()

  const carry = dialog.getByRole('textbox', { name: 'Opening carry-in' })
  await expect.element(carry).toHaveAttribute('aria-invalid', 'true')
  await expect.element(dialog.getByText(message)).toBeVisible()
})

test('BUD-01: editing a rollover budget prefills the base, keeps June and the period', async () => {
  renderBudgets({ budgets: [rolloverBudget] })
  setBudgetResolved()

  await page.getByRole('button', { name: 'Edit Groceries budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit budget' })
  await expect
    .element(dialog.getByRole('radio', { name: /Carry forward/ }))
    .toBeChecked()
  // AC8.3: an amount edit keeps the viewed month — no D5 jump.
  await expect
    .element(dialog.getByRole('combobox', { name: 'Applies from' }))
    .toHaveValue(MONTH)
  // The input holds the BASE limit, never the carried allowance.
  await expect
    .element(dialog.getByRole('textbox', { name: 'Monthly amount' }))
    .toHaveValue('₹5,000.00')
  await dialog.getByRole('textbox', { name: 'Monthly amount' }).fill('6000')
  await dialog.getByRole('button', { name: 'Save changes' }).click()

  // No openingCarry travels: the field was shown but never typed into, so
  // the run's stored opening carry is inherited, not overwritten.
  expect(setBudget).toHaveBeenCalledWith({
    data: {
      categoryId: GROCERIES,
      amount: '6000',
      month: MONTH,
      periodKind: 'rollover',
    },
  })
})

test('BUD-01: the edit dialog prefills the stored carry settings and an emptied cap clears it', async () => {
  renderBudgets({ budgets: [rolloverCappedBudget] })
  setBudgetResolved()

  await page.getByRole('button', { name: 'Edit Groceries budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit budget' })
  // The stored knobs are visible: the row's ₹5,000 cap (the opening carry
  // is 0, so the carry field keeps its 0 placeholder value).
  const cap = dialog.getByRole('textbox', {
    name: 'Cap on carried allowance (optional)',
  })
  await expect.element(cap).toHaveValue('₹5,000.00')

  // Saving with the cap untouched inherits it — nothing about the cap travels.
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  expect(vi.mocked(setBudget).mock.lastCall?.[0].data).not.toHaveProperty(
    'carryCap',
  )
  await expect
    .element(page.getByText('Budget saved for Groceries.'))
    .toBeVisible()

  // Re-open and EMPTY the prefilled cap: an explicit null clears it.
  vi.mocked(setBudget).mockClear()
  await page.getByRole('button', { name: 'Edit Groceries budget' }).click()
  const reopened = page.getByRole('dialog', { name: 'Edit budget' })
  await reopened
    .getByRole('textbox', { name: 'Cap on carried allowance (optional)' })
    .fill('')
  await reopened.getByRole('button', { name: 'Save changes' }).click()
  expect(vi.mocked(setBudget).mock.lastCall?.[0].data).toMatchObject({
    categoryId: GROCERIES,
    carryCap: null,
  })
})

test('BUD-01: the edit dialog shows a stored opening carry; untouched it is inherited', async () => {
  renderBudgets({
    budgets: [
      budgetRow({
        id: 'budget-rollover-opening',
        categoryId: GROCERIES,
        categoryName: 'Groceries',
        status: 'ok',
        spentMinor: 1_090_000,
        remainingMinor: 410_000,
        periodKind: 'rollover',
        baseMinor: 500_000,
        carryInMinor: 1_000_000,
        openingCarryMinor: 1_000_000,
      }),
    ],
  })
  setBudgetResolved()

  await page.getByRole('button', { name: 'Edit Groceries budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit budget' })
  // The stored opening carry is visible in the field (it was the run's
  // first month — this very row typed it).
  await expect
    .element(dialog.getByRole('textbox', { name: 'Opening carry-in' }))
    .toHaveValue('₹10,000.00')

  // Untouched → omitted → the server keeps the stored carry.
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  expect(vi.mocked(setBudget).mock.lastCall?.[0].data).not.toHaveProperty(
    'openingCarry',
  )
})

test('BUD-01 helpers: D5/D6 month defaults, run-start visibility, preview lines', () => {
  expect(defaultPeriodMonth('monthly', '2026-06')).toBe('2026-07')
  expect(defaultPeriodMonth('rollover', '2026-06')).toBe('2026-07')
  expect(defaultPeriodMonth('annual', '2026-06')).toBe('2027-01')
  expect(defaultPeriodMonth('annual', '2026-12')).toBe('2027-01')

  // Create mode: every rollover month starts a run.
  expect(
    openingCarryVisible({
      editing: false,
      viewedMonth: '2026-06',
      chosenMonth: '2026-06',
    }),
  ).toBe(true)
  // Provable mid-run: the month before the chosen one is the viewed month,
  // governed by the very rollover row being edited.
  expect(
    openingCarryVisible({
      editing: true,
      budgetPeriodKind: 'rollover',
      viewedMonth: '2026-06',
      chosenMonth: '2026-07',
    }),
  ).toBe(false)
  // In doubt (two months forward, or a same-month edit) → show the field.
  expect(
    openingCarryVisible({
      editing: true,
      budgetPeriodKind: 'rollover',
      viewedMonth: '2026-06',
      chosenMonth: '2026-08',
    }),
  ).toBe(true)
  expect(
    openingCarryVisible({
      editing: true,
      budgetPeriodKind: 'rollover',
      viewedMonth: '2026-06',
      chosenMonth: '2026-06',
    }),
  ).toBe(true)

  // The options horizon always reaches next January.
  expect(budgetMonthOptions('2026-06', '2026-06')).toContain('2027-01')

  expect(
    budgetPreviewLine({
      periodKind: 'monthly',
      amountMinor: 500_000,
      openingCarryMinor: 0,
      month: '2026-06',
      currency: 'INR',
    }),
  ).toBe('From June 2026: ₹5,000.00 a month = ₹5,000.00 allowance.')
  expect(
    budgetPreviewLine({
      periodKind: 'rollover',
      amountMinor: 500_000,
      openingCarryMinor: 1_000_000,
      month: '2026-07',
      currency: 'INR',
    }),
  ).toBe(
    'From July 2026: ₹5,000.00 a month + ₹10,000.00 carried in = ₹15,000.00 allowance.',
  )
  expect(
    budgetPreviewLine({
      periodKind: 'annual',
      amountMinor: 6_000_000,
      openingCarryMinor: 0,
      month: '2027-01',
      currency: 'INR',
      yearToDate: { year: '2026', spentMinor: 1_200_000 },
    }),
  ).toBe(
    'From January 2027: ₹60,000.00 for the year — about ₹5,000.00 a month. ₹12,000.00 is already spent in 2026 (year to date).',
  )
  expect(
    budgetPreviewLine({
      periodKind: 'annual',
      amountMinor: 6_000_000,
      openingCarryMinor: 0,
      month: '2027-01',
      currency: 'INR',
    }),
  ).toBe(
    'From January 2027: ₹60,000.00 for the year — about ₹5,000.00 a month.',
  )

  // Display-only percentages, integer-exact (mulDivRound semantics).
  expect(integerPercent(1_200_000, 6_000_000)).toBe(20)
  expect(integerPercent(3, 12)).toBe(25)
  expect(integerPercent(1_234_567, 6_000_000)).toBe(21) // 20.576… → 21
  expect(integerPercent(500, 0)).toBe(0)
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
