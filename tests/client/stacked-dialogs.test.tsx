import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'

import { TransactionDialog } from '../../src/features/transactions/components/transaction-dialog'
import { TransactionDetailDialog } from '../../src/features/transactions/components/transaction-detail-dialog'
import type { CategoryDto } from '../../src/features/categories/schema'
import type {
  CategorySnapshot,
  TransactionDto,
} from '../../src/features/transactions/schema'

// Stacked dialogs run through the same Modal primitive, so the static
// positioning style (see the dialog tests) is enough to keep every
// element in normal flow — the assertions below are about focus, not
// layout.
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

// The detail dialog fetches revisions; keep the server graph out.
vi.mock('../../src/features/payment-cards/server/functions', () => ({
  listPaymentCards: vi.fn().mockResolvedValue({
    asOf: '2026-06-15',
    items: [],
    nextCursor: null,
    entryEnabled: false,
  }),
}))

vi.mock('../../src/features/transactions/server/functions', () => ({
  listRevisions: vi.fn().mockResolvedValue([]),
  createTransaction: vi.fn(),
  updateTransaction: vi.fn(),
  softDeleteTransaction: vi.fn(),
  purgeTransaction: vi.fn(),
  restoreTransaction: vi.fn(),
  listTransactions: vi.fn(),
  listTrash: vi.fn(),
  getAppToday: vi.fn(),
}))

afterEach(cleanup)

const T = '2026-06-15T10:30:00.000Z'

const category: CategoryDto = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Groceries',
  kind: 'expense',
  icon: 'shopping-cart',
  color: '#22c55e',
  sortOrder: 1,
  isFixed: false,
  isArchived: false,
  isSeed: true,
  isInvestment: false,
  createdAt: T,
  updatedAt: T,
}

const snapshot: CategorySnapshot = {
  id: category.id,
  name: category.name,
  color: category.color,
  icon: category.icon,
}

const saved: TransactionDto = {
  id: 'txn-1',
  kind: 'expense',
  amountMinor: 125050,
  currency: 'INR',
  date: '2026-06-15',
  paymentMethod: null,
  cardId: null,
  cardName: null,
  isRefund: false,
  reportingClassification: 'spending',
  categoryId: category.id,
  category: snapshot,
  tags: [],
  notes: null,
  isRecurring: false,
  deletedAt: null,
  createdAt: T,
  updatedAt: T,
}

/**
 * The page's composition: the detail dialog sits on top of the list
 * context, and Edit opens the edit dialog on top of it — both dialogs
 * open at once (transaction-dialog cannot render before the detail).
 */
function Harness() {
  const dialog = useRef<React.ComponentRef<typeof TransactionDialog>>(null)
  const [detailOpen, setDetailOpen] = useState(true)
  return (
    <div>
      <TransactionDetailDialog
        userId="user-1"
        open={detailOpen}
        onOpenChange={setDetailOpen}
        transaction={saved}
        onEdit={(target) => dialog.current?.openEdit(target)}
        onDelete={vi.fn()}
        onDeleted={vi.fn()}
      />
      <TransactionDialog
        ref={dialog}
        today="2026-06-15"
        categories={{ expense: [category], income: [] }}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
      />
    </div>
  )
}

function renderStacked() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
        })
      }
    >
      <Harness />
    </QueryClientProvider>,
  )
}

test('a stacked edit dialog keeps the focus trap on the top dialog', async () => {
  renderStacked()

  const detail = page.getByRole('dialog', { name: 'Transaction details' })
  await expect.element(detail).toBeVisible()

  // Edit opens the edit dialog ON TOP of the detail.
  await detail.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit transaction' })
  await expect.element(edit).toBeVisible()
  await expect.element(detail).toBeVisible()

  // The trap owns the TOP dialog: focus starts inside it and Tab cycles
  // within it, never leaking into the detail underneath.
  const inEdit = () => {
    const active = document.activeElement
    return active ? edit.element().contains(active) : false
  }
  expect(inEdit()).toBe(true)
  await userEvent.keyboard('{Tab}')
  await userEvent.keyboard('{Tab}')
  expect(inEdit()).toBe(true)

  // Escape closes the TOP dialog only; focus returns to its opener
  // (the detail's Edit button) and the detail stays open and usable.
  await userEvent.keyboard('{Escape}')
  await expect.element(edit).not.toBeInTheDocument()
  await expect.element(detail).toBeVisible()
  await expect
    .element(detail.getByRole('button', { name: 'Edit' }))
    .toHaveFocus()

  // The detail's own trap still works after the stack unwound.
  await userEvent.keyboard('{Tab}')
  const inDetail = () => {
    const active = document.activeElement
    return active ? detail.element().contains(active) : false
  }
  expect(inDetail()).toBe(true)
})
