import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { GoalsPage } from '../../src/features/goals/components/goals-page'
import { goalsKeys } from '../../src/features/goals/client/queries'
import type { GoalDto } from '../../src/features/goals/schema'
import {
  achieveGoal,
  addGoalEntry,
  archiveGoal,
  withdrawGoalEntry,
} from '../../src/features/goals/server/functions'

// Keep the Start server graph out of the browser bundle under test (the
// queries read fixtures seeded into the cache; the mocked server functions
// answer the mutations).
vi.mock('../../src/features/goals/server/functions', () => ({
  listGoalTrash: vi.fn(),
  unarchiveGoal: vi.fn(),
  purgeGoal: vi.fn(),
  listGoals: vi.fn(),
  listGoalRevisions: vi.fn(),
  createGoal: vi.fn(),
  updateGoal: vi.fn(),
  archiveGoal: vi.fn(),
  achieveGoal: vi.fn(),
  addGoalEntry: vi.fn(),
  withdrawGoalEntry: vi.fn(),
}))

// The browser-mode tests run without the app stylesheet: keep dialogs
// statically positioned so growing content never shifts under the pointer
// (the same approximation the transaction-dialog tests use).
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(cleanup)

const USER = 'user-1'
const TODAY = '2026-06-15'

const goalRow = (
  partial: Pick<GoalDto, 'id' | 'name'> &
    Partial<GoalDto> & { required: number | null },
): GoalDto => ({
  status: 'active',
  targetMinor: 1_200_000, // ₹12,000.00
  currency: 'INR',
  targetDate: null,
  savedMinor: 300_000, // ₹3,000.00
  remainingMinor: 900_000,
  progressPercent: 0.25,
  entryCount: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z',
  requiredMonthlySavingMinor: partial.required,
  ...partial,
})

// AC11.1 fixtures: one fully specified goal, the two null-required cases
// (past target date, absent target date), and one achieved goal.
const japanTrip = goalRow({
  id: 'goal-japan',
  name: 'Japan trip',
  targetDate: '2027-03-15',
  required: 500_000, // ₹5,000.00 per month
})
const overdue = goalRow({
  id: 'goal-overdue',
  name: 'Old laptop',
  targetDate: '2026-06-01', // before TODAY — the date has passed
  required: null,
})
const noDate = goalRow({
  id: 'goal-nodate',
  name: 'Rainy day fund',
  targetDate: null,
  required: null,
  savedMinor: 0,
  remainingMinor: 1_200_000,
  progressPercent: 0,
  entryCount: 0,
})
const achieved = goalRow({
  id: 'goal-done',
  name: 'New bike',
  status: 'achieved',
  savedMinor: 1_200_000,
  remainingMinor: 0,
  progressPercent: 1,
  required: 0,
})

function renderGoals(goals: GoalDto[] = [japanTrip, overdue, noDate]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(goalsKeys.list(USER), goals)

  const { container } = render(
    <QueryClientProvider client={client}>
      <GoalsPage userId={USER} today={TODAY} />
    </QueryClientProvider>,
  )
  return { container }
}

test('AC11.1: goal cards show progress, amounts and the required monthly saving', async () => {
  renderGoals([japanTrip])

  const card = page.getByRole('article', { name: 'Japan trip' })
  // Match the full sentences — the closed dialogs' hidden defaults carry
  // the same bare amounts.
  await expect
    .element(card.getByText(/Saved ₹3,000\.00 of ₹12,000\.00/))
    .toBeVisible()
  await expect.element(card.getByText('₹9,000.00')).toBeVisible()
  await expect.element(card.getByText('25%')).toBeVisible()
  await expect.element(card.getByText(/Target date: 15 Mar 2027/)).toBeVisible()
  await expect
    .element(
      card.getByText(/Save ₹5,000\.00 per month to finish by 15 Mar 2027\./),
    )
    .toBeVisible()
  await expect
    .element(
      card.getByRole('progressbar', { name: 'Progress saving for Japan trip' }),
    )
    .toBeVisible()
})

test('AC11.1: a past target date shows the em dash, never a computed number', async () => {
  renderGoals([overdue])

  const card = page.getByRole('article', { name: 'Old laptop' })
  await expect
    .element(card.getByText(/Monthly saving: — \(the target date has passed\)/))
    .toBeVisible()
})

test('AC11.1: an absent target date shows the em dash too', async () => {
  renderGoals([noDate])

  const card = page.getByRole('article', { name: 'Rainy day fund' })
  await expect
    .element(card.getByText(/Monthly saving: — \(no target date set\)/))
    .toBeVisible()
  // Nothing saved → the withdraw trigger is disabled.
  const withdraw = card.getByRole('button', {
    name: 'Withdraw from Rainy day fund',
  })
  await expect.element(withdraw).toHaveAttribute('aria-disabled', 'true')
})

test('AC11.1: an achieved goal shows its badge and no entry or edit actions', async () => {
  renderGoals([achieved])

  const card = page.getByRole('article', { name: 'New bike' })
  await expect.element(card.getByText('Achieved')).toBeVisible()
  await expect
    .element(card.getByRole('button', { name: 'Add funds to New bike' }))
    .not.toBeInTheDocument()
  await expect
    .element(card.getByRole('button', { name: 'Edit New bike' }))
    .not.toBeInTheDocument()
  // Archive stays available.
  await expect
    .element(card.getByRole('button', { name: 'Archive New bike' }))
    .toBeVisible()
})

test('AC11.3: add funds validates the contract and sends the raw positive amount', async () => {
  renderGoals([japanTrip])
  vi.mocked(addGoalEntry).mockResolvedValue(japanTrip)

  const card = page.getByRole('article', { name: 'Japan trip' })
  await card.getByRole('button', { name: 'Add funds to Japan trip' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add funds to Japan trip' })
  await expect.element(dialog).toBeVisible()

  // Empty submit → the contract's own message, no server call.
  await dialog.getByRole('button', { name: 'Add funds' }).click()
  await expect.element(page.getByText('Enter an amount.')).toBeVisible()
  expect(addGoalEntry).not.toHaveBeenCalled()

  // Negative input → the contract refuses the sign.
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('-5')
  await dialog.getByRole('button', { name: 'Add funds' }).click()
  await expect
    .element(page.getByText('The amount must be positive.'))
    .toBeVisible()
  expect(addGoalEntry).not.toHaveBeenCalled()

  // Valid: amount stays the RAW string; date defaults to the server's today.
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('1,000')
  await dialog.getByRole('button', { name: 'Add funds' }).click()
  expect(addGoalEntry).toHaveBeenCalledWith({
    data: { goalId: japanTrip.id, amount: '1,000', date: TODAY },
  })
})

test('AC11.3: withdraw is guarded below the available amount', async () => {
  renderGoals([japanTrip])
  vi.mocked(withdrawGoalEntry).mockResolvedValue(japanTrip)

  const card = page.getByRole('article', { name: 'Japan trip' })
  await card.getByRole('button', { name: 'Withdraw from Japan trip' }).click()
  const dialog = page.getByRole('dialog', { name: 'Withdraw from Japan trip' })
  await expect.element(dialog).toBeVisible()
  await expect
    .element(dialog.getByText(/Available to withdraw: ₹3,000.00/))
    .toBeVisible()

  // More than is saved → the client guard refuses before the server.
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('99999')
  await dialog.getByRole('button', { name: 'Withdraw' }).click()
  await expect
    .element(page.getByText('That is more than the ₹3,000.00 saved so far.'))
    .toBeVisible()
  expect(withdrawGoalEntry).not.toHaveBeenCalled()

  await dialog.getByRole('textbox', { name: 'Amount' }).fill('1,000')
  await dialog.getByRole('button', { name: 'Withdraw' }).click()
  expect(withdrawGoalEntry).toHaveBeenCalledWith({
    data: { goalId: japanTrip.id, amount: '1,000', date: TODAY },
  })
})

test('AC11.2: archive asks for confirmation and reports it', async () => {
  renderGoals([japanTrip])
  vi.mocked(archiveGoal).mockResolvedValue({
    ...japanTrip,
    status: 'archived',
  })

  await page.getByRole('button', { name: 'Archive Japan trip' }).click()
  const dialog = page.getByRole('dialog', { name: 'Archive goal' })
  await expect.element(dialog).toBeVisible()
  await expect.element(dialog.getByText(/Archive “Japan trip”/)).toBeVisible()

  await dialog.getByRole('button', { name: 'Archive goal' }).click()
  expect(archiveGoal).toHaveBeenCalledWith({ data: { id: japanTrip.id } })
  await expect.element(page.getByText('Archived Japan trip.')).toBeVisible()
})

test('AC11.1: achieve asks for confirmation and warns it is permanent', async () => {
  renderGoals([japanTrip])
  vi.mocked(achieveGoal).mockResolvedValue({
    ...japanTrip,
    status: 'achieved',
  })

  await page.getByRole('button', { name: 'Mark Japan trip achieved' }).click()
  const dialog = page.getByRole('dialog', { name: 'Mark goal achieved' })
  await expect.element(dialog).toBeVisible()
  await expect.element(dialog.getByText(/permanent/)).toBeVisible()

  await dialog.getByRole('button', { name: 'Mark achieved' }).click()
  expect(achieveGoal).toHaveBeenCalledWith({ data: { id: japanTrip.id } })
  await expect
    .element(page.getByText('Marked Japan trip as achieved.'))
    .toBeVisible()
})

test('AC11.1: with no goals the page shows the empty state', async () => {
  renderGoals([])

  await expect
    .element(page.getByRole('heading', { name: 'No goals yet' }))
    .toBeVisible()
})

// The e2e spec (tests/e2e/visual.spec.ts) clicks the UNSCOPED 'New goal'
// button, so strict mode demands exactly one in every query state. Fixed
// to the budgets precedent: the PageHeader action is the ONLY create
// trigger — the empty state points at it in copy instead of rendering its
// own dialog (which caused the one-off strict-mode flake). The header
// action is unconditional, so it is present in pending/error/empty/loaded.
test('empty and loaded: exactly one New goal trigger, and it opens the dialog', async () => {
  // Empty page: one trigger (in the banner), copy pointing at it.
  renderGoals([])
  const triggers = page.getByRole('button', { name: 'New goal' })
  expect(await triggers.elements()).toHaveLength(1)
  await expect.element(page.getByText(/Press New goal above/)).toBeVisible()

  const headerTrigger = page
    .getByRole('banner')
    .getByRole('button', { name: 'New goal' })
  const dialog = page.getByRole('dialog', { name: 'New goal' })

  // Opening (scoped to the header banner), closing and reopening never
  // exposes more than one 'New goal' dialog.
  await headerTrigger.click()
  await expect.element(dialog).toBeVisible()
  expect(await dialog.elements()).toHaveLength(1)
  // Two 'Close dialog' buttons live inside one dialog (header X + footer)
  // — closing either is the point; `.first()` is the established choice.
  await dialog.getByRole('button', { name: 'Close dialog' }).first().click()
  await expect.element(dialog).not.toBeInTheDocument()
  await headerTrigger.click()
  await expect.element(dialog).toBeVisible()
  expect(
    await page.getByRole('dialog', { name: 'New goal' }).elements(),
  ).toHaveLength(1)

  // Loaded page: still exactly one trigger — the per-card dialogs are
  // 'Edit <name>' — and it still opens.
  cleanup()
  renderGoals([japanTrip])
  expect(await triggers.elements()).toHaveLength(1)
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'New goal' })
    .click()
  await expect.element(dialog).toBeVisible()
  expect(await dialog.elements()).toHaveLength(1)
})
