import { cleanup, render } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'

import type { CategoryDto } from '../../src/features/categories/schema'
import {
  TransactionDialog,
  type TransactionDialogHandle,
} from '../../src/features/transactions/components/transaction-dialog'
import type {
  CategorySnapshot,
  TransactionDto,
} from '../../src/features/transactions/schema'

// The browser-mode tests run without the app stylesheet: the user agent
// CENTRES a modal dialog, so an error paragraph appearing mid-interaction
// re-centres it and shifts fields out from under the pointer. In the app,
// Tailwind reserves each error slot (min-h-5 on the dialog's ErrorText);
// here the closest honest approximation is a statically positioned dialog —
// content then only ever grows downwards, never under the cursor.
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

vi.mock('../../src/hooks/use-investment-reporting', () => ({
  useInvestmentReporting: () => true,
}))

afterEach(cleanup)

const T = '2026-06-15T10:30:00.000Z'

function categoryRow(
  partial: Pick<
    CategoryDto,
    'id' | 'name' | 'kind' | 'icon' | 'color' | 'sortOrder'
  >,
): CategoryDto {
  return {
    isFixed: false,
    isArchived: false,
    isSeed: true,
    isInvestment: false,
    ...partial,
    createdAt: T,
    updatedAt: T,
  }
}

const expenseCategories: CategoryDto[] = [
  categoryRow({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Food & Dining',
    kind: 'expense',
    icon: 'utensils',
    color: '#f97316',
    sortOrder: 1,
  }),
  categoryRow({
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Groceries',
    kind: 'expense',
    icon: 'shopping-cart',
    color: '#22c55e',
    sortOrder: 2,
  }),
  categoryRow({
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Rent',
    kind: 'expense',
    icon: 'house',
    color: '#8b5cf6',
    sortOrder: 3,
  }),
]

const incomeCategories: CategoryDto[] = [
  categoryRow({
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Salary',
    kind: 'income',
    icon: 'banknote',
    color: '#16a34a',
    sortOrder: 1,
  }),
  categoryRow({
    id: '55555555-5555-4555-8555-555555555555',
    name: 'Gifts',
    kind: 'income',
    icon: 'gift',
    color: '#f43f5e',
    sortOrder: 2,
  }),
]

const FOOD = '11111111-1111-4111-8111-111111111111'
const GROCERIES = '22222222-2222-4222-8222-222222222222'
const RENT = '33333333-3333-4333-8333-333333333333'
const SALARY = '44444444-4444-4444-8444-444444444444'

function snapshot(id: string): CategorySnapshot {
  const source = [...expenseCategories, ...incomeCategories].find(
    (row) => row.id === id,
  )!
  return {
    id: source.id,
    name: source.name,
    color: source.color,
    icon: source.icon,
  }
}

const savedTransaction: TransactionDto = {
  id: 'txn-1',
  kind: 'expense',
  amountMinor: 125050,
  currency: 'INR',
  date: '2026-12-11',
  paymentMethod: null,
  cardId: null,
  cardName: null,
  isRefund: false,
  reportingClassification: 'spending',
  categoryId: GROCERIES,
  category: snapshot(GROCERIES),
  tags: ['groceries'],
  notes: 'Weekly shop',
  isRecurring: false,
  deletedAt: null,
  createdAt: '2026-12-11T06:00:00.000Z',
  updatedAt: '2026-12-11T06:00:00.000Z',
}

interface HarnessProps {
  investmentCategoryId?: string
  cards?: { id: string; name: string }[]
  today: string
  recentTransactions?: TransactionDto[]
  tagSuggestions?: string[]
  onCreate: (value: unknown) => Promise<void>
  onUpdate: (id: string, changes: unknown) => Promise<void>
}

/**
 * A page-like harness: the dialog is opened imperatively (the page calls
 * openCreate/openEdit inside its own handlers — showModal must run inside
 * the gesture task for Chromium to route later radio clicks correctly).
 */
function Harness(props: HarnessProps & { editWith?: TransactionDto }) {
  const dialog = useRef<TransactionDialogHandle>(null)
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" onClick={() => dialog.current?.openCreate()}>
        Open
      </button>
      <button
        type="button"
        onClick={() => dialog.current?.openEdit(props.editWith!)}
      >
        Open edit
      </button>
      <TransactionDialog
        ref={dialog}
        today={props.today}
        cards={props.cards}
        onOpenChange={setOpen}
        categories={{
          expense: expenseCategories.map((category) => ({
            ...category,
            isInvestment: category.id === props.investmentCategoryId,
          })),
          income: incomeCategories,
        }}
        recentTransactions={props.recentTransactions}
        tagSuggestions={props.tagSuggestions}
        onCreate={props.onCreate}
        onUpdate={props.onUpdate}
      />
      <output data-testid="open-state">{open ? 'open' : 'closed'}</output>
    </div>
  )
}

function renderDialog(
  props: Omit<HarnessProps, 'onCreate' | 'onUpdate'> & {
    editWith?: TransactionDto
    onCreate?: (value: unknown) => Promise<void>
    onUpdate?: (id: string, changes: unknown) => Promise<void>
  },
) {
  const onCreate = vi
    .fn<(value: unknown) => Promise<void>>()
    .mockResolvedValue(undefined)
  const onUpdate = vi
    .fn<(id: string, changes: unknown) => Promise<void>>()
    .mockResolvedValue(undefined)
  render(
    <Harness
      {...props}
      onCreate={props.onCreate ?? onCreate}
      onUpdate={props.onUpdate ?? onUpdate}
    />,
  )
  return { onCreate, onUpdate }
}

test('create sends the raw amount string, previews it, and lists recent categories first', async () => {
  // Quick-add heuristic: the two most recent transactions' categories.
  const recent = [
    {
      ...savedTransaction,
      id: 'txn-recent-1',
      categoryId: FOOD,
      category: snapshot(FOOD),
      date: '2026-12-10',
    },
    {
      ...savedTransaction,
      id: 'txn-recent-2',
      categoryId: GROCERIES,
      date: '2026-12-09',
    },
  ]
  const { onCreate } = renderDialog({
    today: '2026-12-11',
    recentTransactions: recent,
    tagSuggestions: ['groceries', 'work'],
  })

  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect.element(dialog).toBeVisible()

  const amount = dialog.getByRole('textbox', { name: 'Amount' })
  await expect.element(amount).toHaveFocus()
  await amount.fill('1,250.50')
  await expect.element(dialog.getByText('Records as ₹1,250.50')).toBeVisible()

  const select = dialog
    .getByRole('combobox', { name: 'Category' })
    .element() as HTMLSelectElement
  const groupOptions = (label: string) =>
    [...select.querySelectorAll(`optgroup[label="${label}"] option`)].map(
      (option) => option.textContent,
    )
  expect(groupOptions('Recently used')).toEqual(['Food & Dining', 'Groceries'])
  expect(groupOptions('All categories')).toEqual(['Rent'])

  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  // The datalist makes the tags input a combobox in the accessibility tree.
  await dialog.getByRole('combobox', { name: 'Tags' }).fill('groceries, weekly')
  await dialog.getByRole('textbox', { name: 'Notes' }).fill('Weekly shop')

  await dialog.getByRole('button', { name: 'Add transaction' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledTimes(1)
  // The amount travels as the RAW user string; only the server parses it.
  expect(onCreate).toHaveBeenCalledWith({
    kind: 'expense',
    amount: '1,250.50',
    date: '2026-12-11',
    categoryId: GROCERIES,
    tags: ['groceries', 'weekly'],
    notes: 'Weekly shop',
  })
})

test('the kind toggle swaps the category list and clears a foreign selection', async () => {
  const { onCreate } = renderDialog({ today: '2026-12-11' })

  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  const category = dialog.getByRole('combobox', { name: 'Category' })

  // A valid amount first, so no error paragraph appears during the steps below.
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('42')
  await category.selectOptions(GROCERIES)
  await expect.element(category).toHaveValue(GROCERIES)

  await dialog.getByRole('radio', { name: 'income' }).click()
  await expect
    .element(dialog.getByRole('radio', { name: 'income' }))
    .toBeChecked()
  // Closed selects keep their options out of the accessibility tree, so the
  // list contents are asserted on the DOM directly.
  const options = [
    ...(category.element() as HTMLSelectElement).querySelectorAll('option'),
  ].map((option) => option.textContent)
  expect(options).toEqual(['Choose a category…', 'Salary', 'Gifts'])
  // The expense selection cannot survive the kind switch.
  await expect.element(category).toHaveValue('')

  await category.selectOptions(SALARY)
  await dialog.getByRole('button', { name: 'Add transaction' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'income', categoryId: SALARY }),
  )
})

test('a server field error lands on its field, keeps the draft, and allows correction', async () => {
  const fieldMessage = 'This is an income category — pick an expense one.'
  const onUpdate = vi
    .fn<(id: string, changes: unknown) => Promise<void>>()
    .mockRejectedValueOnce(
      Response.json(
        {
          code: 'VALIDATION',
          message: fieldMessage,
          requestId: 'test-request',
          fieldErrors: { categoryId: fieldMessage },
        },
        { status: 422 },
      ),
    )
    .mockResolvedValueOnce(undefined)
  renderDialog({
    today: '2026-12-11',
    editWith: savedTransaction,
    onUpdate,
  })

  await page.getByRole('button', { name: 'Open edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit transaction' })
  const category = dialog.getByRole('combobox', { name: 'Category' })

  // Prefilled from the saved row; kind is immutable when editing.
  await expect
    .element(dialog.getByRole('textbox', { name: 'Amount' }))
    .toHaveValue('1250.50')
  await expect
    .element(dialog.getByRole('radio', { name: 'expense' }))
    .toBeChecked()
  await expect
    .element(dialog.getByRole('radio', { name: 'expense' }))
    .toBeDisabled()

  await category.selectOptions(RENT)
  await dialog.getByRole('button', { name: 'Save changes' }).click()

  await expect
    .element(dialog.getByRole('alert'))
    .toHaveTextContent(fieldMessage)
  await expect.element(category).toHaveAccessibleDescription(fieldMessage)
  await expect.element(category).toHaveAttribute('aria-invalid', 'true')
  await expect.element(dialog).toBeVisible()
  expect(onUpdate).toHaveBeenCalledTimes(1)

  await category.selectOptions(FOOD)
  await expect.element(dialog.getByRole('alert')).not.toBeInTheDocument()
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  // Only the changed field is sent; kind is never part of an edit payload.
  expect(onUpdate).toHaveBeenLastCalledWith('txn-1', { categoryId: FOOD })
})

test('Escape and Cancel discard the draft, restore focus, and never submit', async () => {
  const { onCreate } = renderDialog({ today: '2026-12-11' })
  const trigger = page.getByRole('button', { name: 'Open' })

  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  const amount = dialog.getByRole('textbox', { name: 'Amount' })
  await amount.fill('99')
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()

  await trigger.click()
  // The dialog reopens on a fresh draft, not the discarded one.
  await expect
    .element(page.getByRole('textbox', { name: 'Amount' }))
    .toHaveValue('')
  await page.getByRole('textbox', { name: 'Amount' }).fill('55')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()

  expect(onCreate).not.toHaveBeenCalled()
})

test('a submit click validates in place and an empty draft never saves', async () => {
  // The amount field is focused from open; the submit button must not blur
  // it (mousedown default) — blur + submit validation in the same tick
  // dropped the errors, so an empty submit silently did nothing.
  const { onCreate } = renderDialog({ today: '2026-12-11' })
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  await expect.element(dialog).toBeVisible()

  await dialog.getByRole('button', { name: 'Add transaction' }).click()
  await expect.element(dialog.getByText('Enter an amount.')).toBeVisible()
  expect(onCreate).not.toHaveBeenCalled()

  await dialog.getByRole('textbox', { name: 'Amount' }).fill('250')
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  await dialog.getByRole('button', { name: 'Add transaction' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledTimes(1)
})

test('repeat recent creates a fresh draft for today and waits for confirmation', async () => {
  const { onCreate, onUpdate } = renderDialog({
    today: '2026-12-13',
    recentTransactions: [
      { ...savedTransaction, id: 'auto', amountMinor: 999, isRecurring: true },
      savedTransaction,
    ],
  })
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  const repeat = dialog.getByRole('button', { name: /Groceries/ })
  await repeat.click()
  const amount = dialog.getByRole('textbox', { name: 'Amount' })
  await expect.element(amount).toHaveValue('1250.50')
  expect(onCreate).not.toHaveBeenCalled()
  await amount.fill('89')
  await expect.element(repeat).toBeDisabled()
  await dialog.getByRole('button', { name: 'Add transaction' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledWith({
    kind: 'expense',
    amount: '89',
    date: '2026-12-13',
    categoryId: GROCERIES,
    tags: ['groceries'],
    notes: 'Weekly shop',
  })
  expect(onUpdate).not.toHaveBeenCalled()
})

test('switching to income on an empty draft allows repeating income', async () => {
  renderDialog({
    today: '2026-12-13',
    recentTransactions: [
      {
        ...savedTransaction,
        kind: 'income',
        categoryId: SALARY,
        category: snapshot(SALARY),
      },
    ],
  })
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  await dialog.getByRole('radio', { name: 'income' }).click()
  await dialog.getByRole('button', { name: /Salary/ }).click()
  await expect
    .element(dialog.getByRole('combobox', { name: 'Category' }))
    .toHaveValue(SALARY)
})

test('submits a repayment with a card destination and no expense category', async () => {
  const card = {
    id: '13290b8a-0ede-4256-96d4-aa87f58663b6',
    name: 'Everyday card',
  }
  const { onCreate } = renderDialog({ today: '2026-12-11', cards: [card] })
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  await dialog.getByRole('radio', { name: 'Pay card' }).click()
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('300')
  await dialog
    .getByRole('combobox', { name: 'Card to pay' })
    .selectOptions(card.id)
  await expect
    .element(dialog.getByRole('combobox', { name: 'Category' }))
    .not.toBeInTheDocument()
  await dialog.getByRole('button', { name: 'Add transaction' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledWith({
    kind: 'transfer',
    amount: '300',
    date: '2026-12-11',
    paymentMethod: 'cash_bank',
    cardId: card.id,
    tags: [],
  })
})

test('an edit retains the saved classification until a different category is selected', async () => {
  renderDialog({
    today: '2026-12-11',
    investmentCategoryId: FOOD,
    editWith: { ...savedTransaction, reportingClassification: 'investment' },
  })
  await page.getByRole('button', { name: 'Open edit' }).click()
  const dialog = page.getByRole('dialog')
  await expect.element(dialog.getByText(/Included in savings\./)).toBeVisible()
  const category = dialog.getByRole('combobox', { name: 'Category' })
  await category.selectOptions(RENT)
  await expect.element(dialog.getByText('Counts as spending.')).toBeVisible()
  await category.selectOptions(FOOD)
  await expect.element(dialog.getByText(/Included in savings\./)).toBeVisible()
})

const CLOSED_MONTH_COPY =
  'This date is in a closed month. Past reports and any carried budget allowance from that month onward are recalculated.'

test('BUD-01 D11: a closed-month date warns in create mode without blocking the save', async () => {
  const { onCreate } = renderDialog({ today: '2026-12-11' })
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('250')
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(GROCERIES)
  // Today is not a closed month: no warning.
  await expect
    .element(dialog.getByText(CLOSED_MONTH_COPY))
    .not.toBeInTheDocument()

  // Pick 20 November: the picker opens on December, so step back a month.
  await dialog.getByRole('textbox', { name: 'Date' }).click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })
  await panel.getByRole('button', { name: 'Go to the Previous Month' }).click()
  await panel.getByRole('button', { name: '2026-11-20' }).click()
  await expect.element(dialog.getByText(CLOSED_MONTH_COPY)).toBeVisible()

  // Non-blocking (AC8.10): the past-dated transaction saves normally.
  await dialog.getByRole('button', { name: 'Add transaction' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledWith(
    expect.objectContaining({ date: '2026-11-20' }),
  )
})

test('BUD-01 D11: the warning hides again once the date is back in the current month', async () => {
  renderDialog({ today: '2026-12-11' })
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add transaction' })

  await dialog.getByRole('textbox', { name: 'Date' }).click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })
  await panel.getByRole('button', { name: 'Go to the Previous Month' }).click()
  await panel.getByRole('button', { name: '2026-11-20' }).click()
  await expect.element(dialog.getByText(CLOSED_MONTH_COPY)).toBeVisible()

  await dialog.getByRole('button', { name: 'Today' }).click()
  await expect
    .element(dialog.getByText(CLOSED_MONTH_COPY))
    .not.toBeInTheDocument()
})

test('BUD-01 D11: editing a saved transaction from a closed month warns too', async () => {
  renderDialog({
    today: '2026-12-11',
    editWith: { ...savedTransaction, date: '2026-11-05' },
  })
  await page.getByRole('button', { name: 'Open edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit transaction' })
  await expect.element(dialog.getByText(CLOSED_MONTH_COPY)).toBeVisible()

  await dialog.getByRole('button', { name: 'Today' }).click()
  await expect
    .element(dialog.getByText(CLOSED_MONTH_COPY))
    .not.toBeInTheDocument()
})
