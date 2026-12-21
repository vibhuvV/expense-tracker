import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { TrashPage } from '../../src/features/transactions/components/trash-page'
import { transactionKeys } from '../../src/features/transactions/client/queries'
import type { TransactionDto } from '../../src/features/transactions/schema'
import { budgetsKeys } from '../../src/features/budgets/client/queries'
import { goalsKeys } from '../../src/features/goals/client/queries'
import { netWorthKeys } from '../../src/features/net-worth/client/queries'
import { recurringKeys } from '../../src/features/recurring/client/queries'
import {
  emptyTrash,
  listTrash,
  purgeTransaction,
  restoreTransaction,
} from '../../src/features/transactions/server/functions'
import {
  listRuleTrash,
  restoreRule,
} from '../../src/features/recurring/server/functions'
import { listBudgetTrash } from '../../src/features/budgets/server/functions'
import { listGoalTrash } from '../../src/features/goals/server/functions'
import { listNetWorthTrash } from '../../src/features/net-worth/server/functions'

// The page pulls every feature's server-function graph in; the tests read
// fixtures seeded into the cache and the mocked RPC functions answer the
// mutations — the real chains never load (the same isolation every page
// test here uses).
vi.mock('../../src/features/payment-cards/server/functions', () => ({
  listPaymentCards: vi.fn().mockResolvedValue({
    asOf: '2026-06-15',
    items: [],
    nextCursor: null,
    entryEnabled: false,
  }),
}))

vi.mock('../../src/features/transactions/server/functions', () => ({
  listTransactions: vi.fn(),
  listTrash: vi.fn(),
  listRevisions: vi.fn(),
  restoreTransaction: vi.fn(),
  purgeTransaction: vi.fn(),
  emptyTrash: vi.fn(),
}))
vi.mock('../../src/features/recurring/server/functions', () => ({
  listRules: vi.fn(),
  listRuleRevisions: vi.fn(),
  listRuleTrash: vi.fn(),
  getRule: vi.fn(),
  getRuleDraftFromTransaction: vi.fn(),
  getUpcomingBills: vi.fn(),
  calendarMonth: vi.fn(),
  calendarDay: vi.fn(),
  restoreRule: vi.fn(),
  purgeRule: vi.fn(),
}))
vi.mock('../../src/features/budgets/server/functions', () => ({
  listBudgetsForMonth: vi.fn(),
  listBudgetRevisions: vi.fn(),
  listBudgetTrash: vi.fn(),
  restoreBudget: vi.fn(),
  purgeBudget: vi.fn(),
}))
vi.mock('../../src/features/goals/server/functions', () => ({
  listGoals: vi.fn(),
  listGoalRevisions: vi.fn(),
  listGoalTrash: vi.fn(),
  unarchiveGoal: vi.fn(),
  purgeGoal: vi.fn(),
}))
vi.mock('../../src/features/net-worth/server/functions', () => ({
  listNetWorthAccounts: vi.fn(),
  listNetWorthSnapshots: vi.fn(),
  listNetWorthAccountRevisions: vi.fn(),
  listNetWorthTrash: vi.fn(),
  getNetWorthSeries: vi.fn(),
  unarchiveNetWorthAccount: vi.fn(),
  purgeNetWorthAccount: vi.fn(),
}))

// Keep dialogs statically positioned so confirm content never shifts
// under the pointer (the same approximation every dialog test uses).
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const USER = 'user-1'

const tx: TransactionDto = {
  id: 'tx-1',
  kind: 'expense',
  amountMinor: 32_050, // ₹320.50
  currency: 'INR',
  date: '2026-12-01',
  paymentMethod: null,
  cardId: null,
  cardName: null,
  isRefund: false,
  reportingClassification: 'spending',
  categoryId: 'cat-1',
  category: {
    id: 'cat-1',
    name: 'Food & Dining',
    color: '#e04f4f',
    icon: 'utensils',
  },
  tags: [],
  notes: null,
  isRecurring: false,
  deletedAt: '2026-12-11T15:30:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-11T15:30:00.000Z',
}

// One entry per type, interleaved with the transaction's deletion instant
// so the merged sort is observable; the flags exercise every guard.
const ruleEntry = {
  entityType: 'recurring_rule' as const,
  entityId: 'rule-1',
  label: 'Gym membership',
  deletedAt: '2026-12-10T09:00:00.000Z',
  canRestore: true,
  canPurge: true,
}
const budgetEntry = {
  entityType: 'budget' as const,
  entityId: 'budget-1',
  label: 'Groceries December',
  deletedAt: '2026-12-11T08:00:00.000Z',
  canRestore: false, // its category is archived
  canPurge: true,
}
const goalEntry = {
  entityType: 'savings_goal' as const,
  entityId: 'goal-1',
  label: 'Japan trip',
  deletedAt: '2026-12-09T10:00:00.000Z',
  canRestore: true,
  canPurge: false, // goals with entries are never purgeable (AC11.2)
}
const accountEntry = {
  entityType: 'net_worth_account' as const,
  entityId: 'account-1',
  label: 'Old bank',
  deletedAt: '2026-12-12T07:00:00.000Z',
  canRestore: true,
  canPurge: false, // accounts with snapshots are never purgeable
}

function seedAndRender(ruleEntries = [ruleEntry]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(transactionKeys.trash(USER, { pageSize: 50 }), {
    pages: [{ items: [tx], nextCursor: null }],
    pageParams: [undefined],
  })
  client.setQueryData(recurringKeys.trash(USER), ruleEntries)
  client.setQueryData(budgetsKeys.trash(USER), [budgetEntry])
  client.setQueryData(goalsKeys.trash(USER), [goalEntry])
  client.setQueryData(netWorthKeys.trash(USER), [accountEntry])

  // Refetches after invalidation must resolve, or the queries would error.
  vi.mocked(listTrash).mockResolvedValue({ items: [tx], nextCursor: null })
  vi.mocked(listRuleTrash).mockResolvedValue(ruleEntries)
  vi.mocked(listBudgetTrash).mockResolvedValue([budgetEntry])
  vi.mocked(listGoalTrash).mockResolvedValue([goalEntry])
  vi.mocked(listNetWorthTrash).mockResolvedValue([accountEntry])
  vi.mocked(restoreTransaction).mockResolvedValue(tx)
  vi.mocked(purgeTransaction).mockResolvedValue(undefined as never)
  vi.mocked(emptyTrash).mockResolvedValue({ count: 2 })

  const invalidateSpy = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <TrashPage userId={USER} />
    </QueryClientProvider>,
  )
  return { client, invalidateSpy }
}

const invalidatedKeys = (spy: {
  mock: { calls: readonly unknown[] }
}): unknown[] =>
  spy.mock.calls.map(
    (call) => ((call as unknown[])[0] as { queryKey: unknown }).queryKey,
  )

const row = (label: RegExp) => page.getByRole('article', { name: label })

const rowButton = (label: RegExp, name: string) =>
  row(label).getByRole('button', { name }).elements()[0] as HTMLButtonElement

test('AC14.1: the five sources merge into one newest-deletion-first list with type badges', async () => {
  seedAndRender()

  const names = page
    .getByRole('article')
    .elements()
    .map((element) => element.getAttribute('aria-label') ?? '')
  expect(names).toHaveLength(5)
  expect(names[0]).toContain('Old bank') // 12 Dec 07:00
  expect(names[1]).toMatch(/₹320\.50/) // 11 Dec 15:30
  expect(names[2]).toContain('Groceries December') // 11 Dec 08:00
  expect(names[3]).toContain('Gym membership') // 10 Dec 09:00
  expect(names[4]).toContain('Japan trip') // 9 Dec 10:00

  // Every row carries its entity-type badge.
  await expect.element(row(/₹320\.50/).getByText('Transaction')).toBeVisible()
  await expect.element(row(/Gym membership/).getByText('Rule')).toBeVisible()
  await expect
    .element(row(/Groceries December/).getByText('Budget'))
    .toBeVisible()
  await expect.element(row(/Japan trip/).getByText('Goal')).toBeVisible()
  await expect.element(row(/Old bank/).getByText('Account')).toBeVisible()
})

test('AC14.1: guarded rows show the reason on their disabled Restore / Delete', async () => {
  seedAndRender()

  // Budget: category archived → restore refused, with the reason as text.
  expect(rowButton(/Groceries December/, 'Restore').disabled).toBe(true)
  await expect
    .element(row(/Groceries December/).getByText(/category is archived/))
    .toBeVisible()

  // Goal with entries: purge refused (AC11.2), restore fine.
  expect(rowButton(/Japan trip/, 'Delete permanently').disabled).toBe(true)
  await expect
    .element(row(/Japan trip/).getByText(/never be permanently deleted/))
    .toBeVisible()
  expect(rowButton(/Japan trip/, 'Restore').disabled).toBe(false)

  // Account with snapshots: purge refused, restore fine.
  expect(rowButton(/Old bank/, 'Delete permanently').disabled).toBe(true)
  expect(rowButton(/Old bank/, 'Restore').disabled).toBe(false)

  // An unguarded entry keeps both actions live.
  expect(rowButton(/Gym membership/, 'Restore').disabled).toBe(false)
  expect(rowButton(/Gym membership/, 'Delete permanently').disabled).toBe(false)
})

test('restoring a transaction calls the mutation and invalidates lists, Trash and health score', async () => {
  const { invalidateSpy } = seedAndRender()

  await page.getByRole('button', { name: 'Restore this expense' }).click()

  await expect
    .element(
      page
        .getByText('Restored — the transaction is back in your lists.')
        .first(),
    )
    .toBeVisible()
  expect(restoreTransaction).toHaveBeenCalledWith({ data: { id: 'tx-1' } })
  const keys = invalidatedKeys(invalidateSpy)
  expect(keys).toContainEqual(['transactions', USER])
  expect(keys).toContainEqual(['trash', USER])
  expect(keys).toContainEqual(['health-score', USER])
})

test('restoring a rule invalidates the recurring aggregate (its Trash nested under it)', async () => {
  const { invalidateSpy } = seedAndRender()

  await row(/Gym membership/)
    .getByRole('button', { name: 'Restore' })
    .click()

  await vi.waitFor(() => {
    expect(restoreRule).toHaveBeenCalledWith({ data: { id: 'rule-1' } })
  })
  await expect
    .element(page.getByText(/the rule is back in your rules list/).first())
    .toBeVisible()
  expect(invalidatedKeys(invalidateSpy)).toContainEqual(['recurring', USER])
})

test('ADR-0006: the deletion instant renders in the user zone, not as the UTC day', async () => {
  // 15 Jun 20:30Z is 16 Jun 02:00 in Asia/Kolkata (USER_TIME_ZONE) — the
  // naive UTC slice would show the wrong day for deletions before 05:30
  // local, exactly the instant→day conversion ADR-0006 forbids.
  seedAndRender([
    {
      ...ruleEntry,
      label: 'Near midnight',
      deletedAt: '2026-06-15T20:30:00.000Z',
    },
  ])

  const nearMidnight = row(/Near midnight/)
  await expect
    .element(nearMidnight.getByText('Deleted 16 Jun 2026, 02:00'))
    .toBeVisible()
  expect(nearMidnight.getByText(/15 Jun 2026/).elements()).toHaveLength(0)
})

test('AC14.1: purging a transaction confirms, then deletes permanently', async () => {
  const { invalidateSpy } = seedAndRender()

  await row(/₹320\.50/)
    .getByRole('button', { name: 'Delete permanently' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Delete permanently' })
  await expect.element(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Delete permanently' }).click()

  await expect.element(page.getByText('Deleted forever.').first()).toBeVisible()
  expect(purgeTransaction).toHaveBeenCalledWith({ data: { id: 'tx-1' } })
  expect(invalidatedKeys(invalidateSpy)).toContainEqual(['trash', USER])
})

test('AC14.1: Empty trash is transaction-scoped, explains the count semantics and purges everything', async () => {
  const { invalidateSpy } = seedAndRender()

  await page.getByRole('button', { name: /Empty trash/ }).click()
  const dialog = page.getByRole('dialog', {
    name: 'Empty the transactions trash',
  })
  await expect.element(dialog).toBeVisible()
  // Count semantics: everything, including rows beyond the loaded page.
  await expect
    .element(dialog.getByText(/every deleted transaction/))
    .toBeVisible()
  // The scoping note sits next to the button.
  await expect.element(page.getByText(/Transactions only/)).toBeVisible()

  await dialog.getByRole('button', { name: 'Empty trash' }).click()

  await expect
    .element(page.getByText(/Transactions trash emptied/).first())
    .toBeVisible()
  expect(emptyTrash).toHaveBeenCalledOnce()
  expect(invalidatedKeys(invalidateSpy)).toContainEqual(['trash', USER])
})
