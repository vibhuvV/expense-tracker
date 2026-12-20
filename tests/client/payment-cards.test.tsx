import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import {
  CardDialog,
  type CardSave,
} from '../../src/features/payment-cards/components/card-dialog'
import { PaymentMethods } from '../../src/features/payment-cards/components/payment-methods'
import type {
  PaymentCardDto,
  PaymentCardPage,
} from '../../src/features/payment-cards/schema'
import {
  createPaymentCard,
  listPaymentCards,
  setPaymentCardArchived,
} from '../../src/features/payment-cards/server/functions'

vi.mock('../../src/features/payment-cards/server/functions', () => ({
  createPaymentCard: vi.fn(),
  listPaymentCards: vi.fn(),
  setPaymentCardArchived: vi.fn(),
  updatePaymentCard: vi.fn(),
}))

document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const today = '2026-12-10'
const card: PaymentCardDto = {
  id: '3cc3206d-e765-4d27-9082-27314d9023a7',
  name: 'Everyday card',
  issuer: 'Example Bank',
  nickname: null,
  lastFour: '0007',
  openingDate: '2026-12-01',
  openingAmountMinor: 50_000,
  currency: 'INR',
  creditLimitMinor: null,
  statementDay: 25,
  dueDay: 10,
  outstandingMinor: 32_050,
  revision: 4,
  archivedAt: null,
}

function cardPage(
  items: PaymentCardDto[],
  nextCursor: string | null = null,
): PaymentCardPage & { entryEnabled: boolean } {
  return { asOf: today, items, nextCursor, entryEnabled: true }
}

function renderPaymentMethods() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  render(
    <QueryClientProvider client={client}>
      <PaymentMethods userId="user" dateFormat="DD/MM/YYYY" />
    </QueryClientProvider>,
  )
}

test('shows cash and debt, then loads an archived card with credit', async () => {
  const archived = {
    ...card,
    id: '19dd7f22-21bd-466d-a156-f8489aeadaf6',
    name: 'Travel card',
    outstandingMinor: -1_200,
    archivedAt: '2026-12-05T00:00:00.000Z',
  }
  vi.mocked(listPaymentCards)
    .mockResolvedValueOnce(cardPage([card], card.id))
    .mockResolvedValueOnce(cardPage([archived]))
  renderPaymentMethods()

  const cash = page.getByRole('listitem').filter({ hasText: 'Cash & Bank' })
  await expect.element(cash.getByText('Default for new expenses')).toBeVisible()
  await expect.element(cash).not.toHaveTextContent('₹')
  const everyday = page.getByRole('article', { name: 'Everyday card' })
  await expect
    .element(everyday.getByText('Outstanding debt', { exact: true }))
    .toBeVisible()
  await expect
    .element(everyday.getByText('₹320.50', { exact: true }))
    .toBeVisible()
  await expect
    .element(everyday.getByText('01/12/2026', { exact: true }))
    .toBeVisible()
  await page.getByRole('button', { name: 'Load more cards' }).click()
  const travel = page.getByRole('article', { name: 'Travel card' })
  await expect
    .element(travel.getByText('Credit balance', { exact: true }))
    .toBeVisible()
  await expect
    .element(travel.getByText('₹12.00', { exact: true }))
    .toBeVisible()
  await expect
    .element(travel.getByText('Archived', { exact: true }))
    .toBeVisible()
  expect(listPaymentCards).toHaveBeenLastCalledWith(
    expect.objectContaining({
      data: { includeArchived: true, cursor: card.id },
    }),
  )
})

test('requires a signed opening amount and preserves leading zeros in the last four', async () => {
  vi.mocked(listPaymentCards).mockResolvedValue(cardPage([]))
  vi.mocked(createPaymentCard).mockResolvedValue(card)
  renderPaymentMethods()

  await page.getByRole('button', { name: 'Add credit card' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add credit card' })
  await dialog.getByRole('textbox', { name: 'Card name' }).fill('Everyday card')
  const save = dialog.getByRole('button', { name: 'Save card' })
  await save.click()
  await expect.element(dialog.getByText('Enter a balance.')).toBeVisible()
  expect(createPaymentCard).not.toHaveBeenCalled()

  await dialog
    .getByRole('textbox', { name: 'Opening amount owed in INR' })
    .fill('-125.50')
  await dialog
    .getByRole('textbox', { name: 'Last four digits (optional)' })
    .fill('0007')
  await save.click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(createPaymentCard).toHaveBeenCalledWith({
    data: expect.objectContaining({
      name: 'Everyday card',
      openingDate: today,
      openingAmount: '-125.50',
      lastFour: '0007',
    }),
  })
})

test('edits only changed fields using the revision shown when the form opened', async () => {
  const onSave = vi
    .fn<(input: CardSave) => Promise<void>>()
    .mockResolvedValue(undefined)
  const view = render(<CardDialog card={card} today={today} onSave={onSave} />)
  await page.getByRole('button', { name: 'Edit Everyday card' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit credit card' })
  await expect
    .element(dialog.getByText(/recalculates this card’s outstanding balance/))
    .toBeVisible()
  await expect
    .element(
      dialog.getByRole('textbox', { name: 'Opening amount owed in INR' }),
    )
    .toHaveValue('500.00')
  view.rerender(
    <CardDialog
      card={{ ...card, revision: 5, dueDay: 12 }}
      today={today}
      onSave={onSave}
    />,
  )
  await dialog
    .getByRole('textbox', { name: 'Last four digits (optional)' })
    .fill('')
  await dialog.getByRole('button', { name: 'Save card' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(onSave).toHaveBeenCalledWith({
    kind: 'update',
    input: { id: card.id, expectedRevision: 4, lastFour: null },
  })
})

test('shows why the server blocked archiving a card', async () => {
  vi.mocked(listPaymentCards).mockResolvedValue(cardPage([card]))
  vi.mocked(setPaymentCardArchived).mockRejectedValue(
    Response.json(
      {
        code: 'CONFLICT',
        message: 'Clear the outstanding balance before archiving.',
        requestId: 'fixture',
      },
      { status: 409 },
    ),
  )
  renderPaymentMethods()
  await page.getByRole('button', { name: 'Archive Everyday card' }).click()
  const dialog = page.getByRole('dialog', { name: 'Archive card' })
  await dialog.getByRole('button', { name: 'Archive card' }).click()
  await expect
    .element(dialog.getByRole('alert'))
    .toHaveTextContent('Clear the outstanding balance before archiving.')
  expect(setPaymentCardArchived).toHaveBeenCalledWith({
    data: { id: card.id, expectedRevision: 4, archived: true },
  })
})

test('shows existing card balances with card entry disabled', async () => {
  vi.mocked(listPaymentCards).mockResolvedValue({
    ...cardPage([card]),
    entryEnabled: false,
  })
  renderPaymentMethods()
  await expect
    .element(page.getByRole('article', { name: card.name }))
    .toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Add credit card' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: `Edit ${card.name}` }))
    .not.toBeInTheDocument()
})
