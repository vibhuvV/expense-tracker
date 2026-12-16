import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { NetWorthPage } from '../../src/features/net-worth/components/net-worth-page'
import { netWorthKeys } from '../../src/features/net-worth/client/queries'
import type {
  AccountWithBalance,
  NetWorthCurrent,
  NetWorthSeries,
  SnapshotDto,
} from '../../src/features/net-worth/schema'
import {
  archiveNetWorthAccount,
  createNetWorthAccount,
  saveNetWorthSnapshots,
  updateNetWorthAccount,
} from '../../src/features/net-worth/server/functions'

// Keep the Start server graph out of the browser bundle under test (the
// queries read fixtures seeded into the cache; the mocked server functions
// answer the mutations).
vi.mock('../../src/features/net-worth/server/functions', () => ({
  listNetWorthTrash: vi.fn(),
  unarchiveNetWorthAccount: vi.fn(),
  purgeNetWorthAccount: vi.fn(),
  listNetWorthAccounts: vi.fn(),
  listNetWorthAccountRevisions: vi.fn(),
  saveNetWorthSnapshots: vi.fn(),
  getNetWorthSeries: vi.fn(),
  createNetWorthAccount: vi.fn(),
  updateNetWorthAccount: vi.fn(),
  archiveNetWorthAccount: vi.fn(),
  listNetWorthSnapshots: vi.fn(),
}))

// The browser-mode tests run without the app stylesheet: keep dialogs
// statically positioned so growing content never shifts under the pointer
// (the same approximation the other dialog tests use).
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(cleanup)

const USER = 'user-1'
const TODAY = '2026-06-15'

const accountRow = (
  partial: Pick<AccountWithBalance, 'id' | 'name' | 'type'> &
    Partial<AccountWithBalance>,
): AccountWithBalance => ({
  kind: 'bank',
  currency: 'INR',
  sortOrder: 0,
  notes: null,
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z',
  currentBalanceMinor: null,
  lastSnapshotDate: null,
  ...partial,
})

// AC10.1–AC10.4 fixtures: an asset with a balance, a liability entered as
// POSITIVE money owed (the sign convention of AC10.3), an asset with no
// snapshot yet, and an ARCHIVED account whose history stays but which is
// excluded from the current totals.
const bank = accountRow({
  id: 'acc-bank',
  name: 'HDFC Savings',
  type: 'asset',
  kind: 'bank',
  currentBalanceMinor: 100_000_00, // ₹1,00,000.00
  lastSnapshotDate: '2026-06-01',
})
const loan = accountRow({
  id: 'acc-loan',
  name: 'Car loan',
  type: 'liability',
  kind: 'loan',
  sortOrder: 1,
  currentBalanceMinor: 5_000_000, // ₹50,000.00 owed
  lastSnapshotDate: '2026-05-20',
})
const wallet = accountRow({
  id: 'acc-cash',
  name: 'Wallet cash',
  type: 'asset',
  kind: 'cash',
  sortOrder: 2,
})
const oldFd = accountRow({
  id: 'acc-fd',
  name: 'Old FD',
  type: 'asset',
  kind: 'other',
  sortOrder: 3,
  archivedAt: '2026-04-10T00:00:00.000Z',
  currentBalanceMinor: 50_000_00, // ₹50,000.00 — history only
  lastSnapshotDate: '2026-04-10',
})

const currentFixture: NetWorthCurrent = {
  asOfDate: TODAY,
  accounts: [bank, loan, wallet, oldFd],
  // Server-computed: archived Old FD is NOT in these totals. Liabilities are
  // positive money owed; net = assets − liabilities.
  totals: [
    {
      currency: 'INR',
      assetsMinor: 100_000_00,
      liabilitiesMinor: 5_000_000,
      netMinor: 5_000_000, // ₹50,000.00
    },
  ],
}

// One series with BOTH sign conventions in history — April keeps an
// old-convention row (liability entered negative, a credit), May/June use
// the current positive-entered convention, and June's net dips negative.
// The chart's zero-crossing domain and signed axis ticks must read all of it.
const seriesFixture: NetWorthSeries = {
  points: [
    {
      month: '2026-04',
      totals: [
        {
          currency: 'INR',
          assetsMinor: 150_000_00,
          liabilitiesMinor: -5_000_000, // old row: credit balance
          netMinor: 200_000_00, // ₹2,00,000.00 (liability adds back)
        },
      ],
    },
    {
      month: '2026-05',
      totals: [
        {
          currency: 'INR',
          assetsMinor: 120_000_00,
          liabilitiesMinor: 5_000_000, // positive: money owed
          netMinor: 70_000_00, // ₹70,000.00
        },
      ],
    },
    {
      month: '2026-06',
      totals: [
        {
          currency: 'INR',
          assetsMinor: 10_000_00,
          liabilitiesMinor: 5_000_000,
          netMinor: -40_000_00, // net legitimately negative
        },
      ],
    },
  ],
}

const snapshotsFixture: SnapshotDto[] = [
  {
    accountId: bank.id,
    accountName: bank.name,
    asOfDate: '2026-06-01',
    balanceMinor: 100_000_00,
    currency: 'INR',
    createdAt: '2026-06-01T10:00:00.000Z',
  },
  {
    accountId: loan.id,
    accountName: loan.name,
    asOfDate: '2026-05-20',
    balanceMinor: 5_000_000,
    currency: 'INR',
    createdAt: '2026-05-20T10:00:00.000Z',
  },
]

function renderNetWorth(current: NetWorthCurrent = currentFixture) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(netWorthKeys.accounts(USER), current)
  client.setQueryData(netWorthKeys.series(USER), seriesFixture)
  client.setQueryData(netWorthKeys.snapshots(USER), snapshotsFixture)

  render(
    <QueryClientProvider client={client}>
      <NetWorthPage userId={USER} today={TODAY} />
    </QueryClientProvider>,
  )
}

test('AC10.3: account balances and the per-currency totals render from fixtures', async () => {
  renderNetWorth()

  const bankCard = page.getByRole('article', { name: 'HDFC Savings' })
  await expect.element(bankCard.getByText('₹1,00,000.00')).toBeInTheDocument()
  await expect
    .element(bankCard.getByText('Last saved 1 Jun 2026'))
    .toBeInTheDocument()

  const loanCard = page.getByRole('article', { name: 'Car loan' })
  await expect.element(loanCard.getByText('₹50,000.00')).toBeInTheDocument()

  await expect
    .element(
      page
        .getByRole('article', { name: 'Wallet cash' })
        .getByText('No balance yet'),
    )
    .toBeInTheDocument()

  // The totals tiles: assets, liabilities (positive money owed), net —
  // exact paise; here liabilities and net coincide at ₹50,000.00 (2 tiles).
  const totals = page.getByRole('region', { name: 'Current net worth' })
  await expect.element(totals.getByText('₹1,00,000.00').first()).toBeVisible()
  expect(totals.getByText('₹50,000.00').elements()).toHaveLength(2)
  await expect.element(totals.getByText('₹50,000.00').first()).toBeVisible()
  await expect.element(page.getByText(/As of 15 Jun 2026/)).toBeVisible()
})

test('AC10.2: the form submits RAW balance strings with the chosen date', async () => {
  renderNetWorth()
  vi.mocked(saveNetWorthSnapshots).mockResolvedValue({
    asOfDate: TODAY,
    created: 1,
    updated: 1,
    unchanged: 0,
  })

  await page.getByRole('button', { name: 'Update balances' }).click()
  // The date defaults to the SERVER's today and stays an ISO string.
  const dateField = page.getByRole('textbox', { name: 'As of date' })
  await expect.element(dateField).toHaveValue(TODAY)

  // The loan input arrives prefilled with its formatted (positive) balance;
  // the untouched wallet (no snapshot) contributes nothing.
  const loanInput = page.getByRole('textbox', { name: 'Balance — Car loan' })
  await expect.element(loanInput).toHaveValue('₹50,000.00')

  await page
    .getByRole('textbox', { name: 'Balance — HDFC Savings' })
    .fill('2,00,000')
  await page.getByRole('button', { name: 'Save balances' }).click()

  expect(saveNetWorthSnapshots).toHaveBeenCalledWith({
    data: {
      asOfDate: TODAY,
      balances: [
        { accountId: 'acc-bank', balance: '2,00,000' },
        { accountId: 'acc-loan', balance: '₹50,000.00' },
      ],
    },
  })
  await expect
    .element(page.getByText(/Balances saved as of 15 Jun 2026/))
    .toBeInTheDocument()
})

test('AC10.2: an invalid balance shows the contract message and never submits', async () => {
  renderNetWorth()
  await page.getByRole('button', { name: 'Update balances' }).click()

  await page
    .getByRole('textbox', { name: 'Balance — HDFC Savings' })
    .fill('5.005')
  await page.getByRole('button', { name: 'Save balances' }).click()

  await expect.element(page.getByText('Use at most 2 decimals.')).toBeVisible()
  expect(saveNetWorthSnapshots).not.toHaveBeenCalled()
})

test('AC10.3: archived accounts show in history context, not as current assets', async () => {
  renderNetWorth()

  const fdCard = page.getByRole('article', { name: 'Old FD' })
  await expect.element(fdCard).toBeVisible()
  await expect.element(fdCard.getByText('Archived')).toBeVisible()
  await expect.element(fdCard.getByText('₹50,000.00')).toBeInTheDocument()

  // Not in the Assets list, and no actions on an archived account.
  const assetsSection = page.getByRole('region', { name: 'Assets' })
  await expect
    .element(assetsSection.getByRole('article', { name: 'Old FD' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Archive Old FD' }))
    .not.toBeInTheDocument()

  // The current totals (server fixture) exclude it: assets stay ₹1,00,000.00.
  const totals = page.getByRole('region', { name: 'Current net worth' })
  await expect.element(totals.getByText('₹1,00,000.00').first()).toBeVisible()
})

test('AC10.4: the chart has text tables and the history table mirrors it, newest first', async () => {
  renderNetWorth()

  const chartTable = page.getByRole('table', { name: /Net worth over time/ })
  await expect.element(chartTable).toBeInTheDocument()
  // Mixed sign conventions in one series: April's old-convention row (a
  // negative liability that adds back), May's positive-entered liabilities,
  // and June's net legitimately below zero — all rendered as signed text.
  await expect.element(chartTable.getByText('₹2,00,000.00')).toBeInTheDocument()
  await expect.element(chartTable.getByText('-₹50,000.00')).toBeInTheDocument()
  await expect.element(chartTable.getByText('₹70,000.00')).toBeInTheDocument()
  // May and June both carry ₹50,000.00 of positive-entered liabilities.
  expect(chartTable.getByText('₹50,000.00').elements()).toHaveLength(2)
  await expect.element(chartTable.getByText('-₹40,000.00')).toBeInTheDocument()

  await page.getByText('Monthly history').click()
  const historyTable = page.getByRole('table', {
    name: /Net worth history in INR/,
  })
  await expect.element(historyTable.getByText('Jun 2026')).toBeInTheDocument()
  // Newest first: Jun's net appears before Apr's in the table's text.
  const historyText = (historyTable.element() as HTMLElement).textContent
  const junIndex = historyText.indexOf('Jun 2026')
  const aprIndex = historyText.indexOf('Apr 2026')
  expect(junIndex).toBeGreaterThan(-1)
  expect(aprIndex).toBeGreaterThan(junIndex)

  // The per-account snapshot list renders too.
  await page.getByText('Recent snapshots').click()
  const snapshotsTable = page.getByRole('table', {
    name: /Recent balance snapshots/,
  })
  await expect
    .element(snapshotsTable.getByText('HDFC Savings'))
    .toBeInTheDocument()
})

test('AC10.6: with no accounts the page points at the one header trigger', async () => {
  renderNetWorth({
    asOfDate: TODAY,
    accounts: [],
    totals: [],
  })

  await expect
    .element(page.getByRole('heading', { name: 'No accounts yet' }))
    .toBeVisible()
  // Budgets precedent: the header action is the ONLY create trigger; the
  // empty state references it in copy instead of its own dialog.
  expect(
    await page.getByRole('button', { name: 'New account' }).elements(),
  ).toHaveLength(1)
  await expect
    .element(
      page.getByRole('banner').getByRole('button', { name: 'New account' }),
    )
    .toBeVisible()
  await expect.element(page.getByText(/Press New account above/)).toBeVisible()
})

test('AC10.1: the account dialog validates against the contract and sends raw fields', async () => {
  renderNetWorth()
  vi.mocked(createNetWorthAccount).mockResolvedValue(bank)

  await page.getByRole('button', { name: 'New account' }).click()
  const dialog = page.getByRole('dialog', { name: 'New account' })
  await expect.element(dialog).toBeVisible()

  // Empty submit → the contract's own message, no server call.
  await dialog.getByRole('button', { name: 'Create account' }).click()
  await expect.element(dialog.getByText('Enter a name.')).toBeVisible()
  expect(createNetWorthAccount).not.toHaveBeenCalled()

  await dialog.getByRole('textbox', { name: 'Name' }).fill('Emergency fund')
  await dialog.getByRole('combobox', { name: 'Kind' }).selectOptions('cash')
  await dialog.getByRole('button', { name: 'Create account' }).click()
  expect(createNetWorthAccount).toHaveBeenCalledWith({
    data: { name: 'Emergency fund', type: 'asset', kind: 'cash' },
  })
})

test('AC10.1: archiving asks for confirmation and reports it', async () => {
  renderNetWorth()
  vi.mocked(archiveNetWorthAccount).mockResolvedValue(bank)

  await page.getByRole('button', { name: 'Archive HDFC Savings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Archive account' })
  await expect.element(dialog).toBeVisible()
  await expect.element(dialog.getByText(/Archive “HDFC Savings”/)).toBeVisible()

  await dialog.getByRole('button', { name: 'Archive account' }).click()
  expect(archiveNetWorthAccount).toHaveBeenCalledWith({ data: { id: bank.id } })
  await expect
    .element(page.getByText('Archived HDFC Savings.'))
    .toBeInTheDocument()
})

test('AC10.1: the edit dialog sends only the changed fields', async () => {
  renderNetWorth()
  vi.mocked(updateNetWorthAccount).mockResolvedValue(bank)

  await page.getByRole('button', { name: 'Edit HDFC Savings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit account' })
  await expect.element(dialog).toBeVisible()

  await dialog.getByRole('textbox', { name: 'Name' }).fill('HDFC Salary')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  expect(updateNetWorthAccount).toHaveBeenCalledWith({
    data: { id: bank.id, name: 'HDFC Salary' },
  })
})

test('cancelling a balance edit restores focus and discards drafts', async () => {
  renderNetWorth()
  const trigger = page.getByRole('button', { name: 'Update balances' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Update balances' })
  const input = dialog.getByRole('textbox', { name: 'Balance — Car loan' })
  await input.fill('42')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect.element(trigger).toHaveFocus()
  expect(saveNetWorthSnapshots).not.toHaveBeenCalled()
  await trigger.click()
  await expect.element(input).toHaveValue('₹50,000.00')
})

test('the summary keeps negative balances and separate currency totals', async () => {
  renderNetWorth({
    ...currentFixture,
    totals: [
      {
        currency: 'INR',
        assetsMinor: 100,
        liabilitiesMinor: 150,
        netMinor: -50,
      },
      { currency: 'USD', assetsMinor: 500, liabilitiesMinor: 0, netMinor: 500 },
    ],
  })
  const inr = page.getByRole('region', { name: 'Current net worth (INR)' })
  const usd = page.getByRole('region', { name: 'Current net worth (USD)' })
  await expect.element(inr.getByText('-₹0.50')).toBeVisible()
  await expect.element(usd.getByText('$5.00').first()).toBeVisible()
  await expect.element(usd.getByText('-₹0.50')).not.toBeInTheDocument()
})
