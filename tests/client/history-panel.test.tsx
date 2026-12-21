import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import {
  dayRevisionValue,
  HistoryPanel,
  moneyRevisionValue,
  timestampRevisionValue,
} from '../../src/components/history-panel'
import { recurringKeys } from '../../src/features/recurring/client/queries'
import { RuleHistoryDialog } from '../../src/features/recurring/components/rule-history-dialog'
import type { RecurringRuleDto } from '../../src/features/recurring/schema'
import type { RevisionDto } from '../../src/features/transactions/schema'

// The dialog wiring test exercises the cached-query UI: the RPC layer is
// mocked out and never loads (the same rationale as the page tests).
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

// The browser-mode tests run without the app stylesheet: keep dialogs
// statically positioned so growing content never shifts under the pointer.
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(cleanup)

const T = '2026-06-15T10:30:00.000Z'

const rule: RecurringRuleDto = {
  id: 'rule-1',
  kind: 'expense',
  title: 'Rent',
  notes: null,
  amountMinor: 2_400_000,
  currency: 'INR',
  categoryId: 'cat-1',
  categoryName: 'Rent',
  frequency: 'monthly',
  startDate: '2026-01-31',
  endDate: null,
  status: 'active',
  pausedOn: null,
  cancelledOn: null,
  nextDueDate: '2026-06-30',
  yearlyCostMinor: 28_800_000,
  isInvestment: false,
  occurrenceCount: 5,
  createdAt: T,
  updatedAt: T,
}

// The same field map shape the feature dialogs build (production helpers,
// so the assertions prove the real formatting paths, not test stand-ins).
const fields = {
  amountMinor: { label: 'Amount', format: moneyRevisionValue('INR') },
  title: { label: 'Title' },
  startDate: { label: 'Start date', format: dayRevisionValue('DD_MMM_YYYY') },
  deletedAt: { label: 'Deleted', format: timestampRevisionValue() },
}

const revisions: RevisionDto[] = [
  {
    id: 'rev-2',
    action: 'update',
    diff: {
      amountMinor: { before: 2_000_000, after: 2_400_000 },
      title: { before: 'Rent', after: 'Rent (room 2)' },
    },
    createdAt: '2026-06-01T10:30:00.000Z',
  },
  {
    id: 'rev-1',
    action: 'create',
    diff: {
      title: { before: null, after: 'Rent' },
      amountMinor: { before: null, after: 2_000_000 },
      startDate: { before: null, after: '2026-01-31' },
    },
    createdAt: '2026-01-01T09:00:00.000Z',
  },
]

test('an update entry renders the badge, both sides of each field, newest first', async () => {
  render(<HistoryPanel revisions={revisions} pending={false} fields={fields} />)

  // Newest first: the update is the list's opening entry.
  await expect.element(page.getByText('Edited')).toBeVisible()
  // Each field has a separate row with the original and new values.
  await expect.element(page.getByText('₹20,000.00 → ₹24,000.00')).toBeVisible()
  await expect.element(page.getByText('Rent → Rent (room 2)')).toBeVisible()
})

test('a create entry shows what was set, not a wall of "none → x"', async () => {
  render(<HistoryPanel revisions={revisions} pending={false} fields={fields} />)

  await expect.element(page.getByText('Created')).toBeVisible()
  await expect.element(page.getByText('31 Jan 2026')).toBeVisible()
  await expect
    .element(page.getByText('₹20,000.00', { exact: true }))
    .toBeVisible()
  await expect.element(page.getByText('Rent', { exact: true })).toBeVisible()
})

test('delete and restore entries show before → after for every field', async () => {
  const trashCycle: RevisionDto[] = [
    {
      id: 'rev-restore',
      action: 'restore',
      diff: {
        deletedAt: { before: '2026-06-05T10:30:00.000Z', after: null },
      },
      createdAt: '2026-06-10T10:30:00.000Z',
    },
    {
      id: 'rev-delete',
      action: 'delete',
      diff: {
        deletedAt: { before: null, after: '2026-06-05T10:30:00.000Z' },
      },
      createdAt: '2026-06-05T10:30:00.000Z',
    },
  ]
  render(
    <HistoryPanel
      revisions={trashCycle}
      pending={false}
      fields={{ deletedAt: fields.deletedAt }}
    />,
  )

  await expect.element(page.getByText('Restored')).toBeVisible()
  await expect.element(page.getByText('Moved to Trash')).toBeVisible()
  // 10:30 UTC reads in the app's zone (Asia/Kolkata): 16:00.
  await expect.element(page.getByText('5 Jun 2026, 16:00 → none')).toBeVisible()
  await expect.element(page.getByText('none → 5 Jun 2026, 16:00')).toBeVisible()
})

test('an empty history says so', async () => {
  render(<HistoryPanel revisions={[]} pending={false} fields={fields} />)

  await expect.element(page.getByText('No changes yet.')).toBeVisible()
})

test('a failed fetch shows the message with a retry button', async () => {
  const onRetry = vi.fn()
  render(
    <HistoryPanel
      revisions={undefined}
      pending={false}
      error="Could not load the history."
      onRetry={onRetry}
      fields={fields}
    />,
  )

  await expect
    .element(page.getByText('Could not load the history.'))
    .toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  expect(onRetry).toHaveBeenCalledTimes(1)
})

test('while pending the panel shows the loading skeleton, not an empty state', () => {
  const { container } = render(
    <HistoryPanel revisions={undefined} pending fields={fields} />,
  )

  expect(container.querySelector('.skeleton')).not.toBeNull()
  expect(page.getByText('No changes yet.').elements().length).toBe(0)
})

test('the rule dialog renders the cached revisions inside the named dialog', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  // Seeded like the page tests: the factory's server function is mocked
  // but the cache answers, so no RPC ever leaves the browser.
  client.setQueryData(recurringKeys.revisions('user-1', rule.id), revisions)

  render(
    <QueryClientProvider client={client}>
      <RuleHistoryDialog userId="user-1" rule={rule} />
    </QueryClientProvider>,
  )

  await page.getByRole('button', { name: 'Rule history for Rent' }).click()
  const dialog = page.getByRole('dialog', { name: 'Rule history — Rent' })
  await expect.element(dialog).toBeVisible()
  await expect.element(dialog.getByText('Edited')).toBeVisible()
  await expect
    .element(dialog.getByText('₹20,000.00 → ₹24,000.00'))
    .toBeVisible()
  await expect.element(dialog.getByText('Rent → Rent (room 2)')).toBeVisible()
})
