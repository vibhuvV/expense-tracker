import { cleanup, render } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Locator } from 'vitest/browser'

import type { CategoryDto } from '../../src/features/categories/schema'
import {
  RuleDialog,
  type RuleDialogHandle,
} from '../../src/features/recurring/components/rule-dialog'
import type {
  RecurringRuleDto,
  RuleDraft,
} from '../../src/features/recurring/schema'

vi.mock('../../src/features/payment-cards/server/functions', () => ({
  listPaymentCards: vi.fn().mockResolvedValue({
    asOf: '2026-06-15',
    items: [],
    nextCursor: null,
    entryEnabled: false,
  }),
}))

// Mirror the transaction-dialog test setup: without the app stylesheet a
// modal re-centres when content grows, shifting fields under the pointer.
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(cleanup)

const T = '2026-06-15T10:30:00.000Z'
const TODAY = '2026-06-15'

const EXPENSE_ID = '11111111-1111-4111-8111-111111111111'
const INCOME_ID = '44444444-4444-4444-8444-444444444444'

function categoryRow(
  partial: Pick<CategoryDto, 'id' | 'name' | 'kind'>,
): CategoryDto {
  return {
    icon: 'tag',
    color: '#f97316',
    isFixed: false,
    isArchived: false,
    isSeed: true,
    isInvestment: false,
    sortOrder: 1,
    ...partial,
    createdAt: T,
    updatedAt: T,
  }
}

const categories = {
  expense: [categoryRow({ id: EXPENSE_ID, name: 'Rent', kind: 'expense' })],
  income: [categoryRow({ id: INCOME_ID, name: 'Salary', kind: 'income' })],
}

function ruleRow(partial: Partial<RecurringRuleDto>): RecurringRuleDto {
  return {
    id: 'rule-1',
    kind: 'expense',
    title: 'Rent',
    notes: null,
    amountMinor: 250000,
    currency: 'INR',
    categoryId: EXPENSE_ID,
    categoryName: 'Rent',
    frequency: 'monthly',
    startDate: '2026-01-31',
    endDate: null,
    status: 'active',
    pausedOn: null,
    cancelledOn: null,
    nextDueDate: '2026-06-30',
    yearlyCostMinor: 3000000,
    isInvestment: false,
    occurrenceCount: 2,
    createdAt: T,
    updatedAt: T,
    ...partial,
  }
}

interface HarnessProps {
  draft?: RuleDraft
  editWith?: RecurringRuleDto
  onCreate: (value: unknown) => Promise<void>
  onUpdate: (changes: unknown) => Promise<void>
}

/** Opens the dialog imperatively, the way the pages do. */
function Harness(props: HarnessProps) {
  const dialog = useRef<RuleDialogHandle>(null)
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" onClick={() => dialog.current?.openCreate()}>
        Open
      </button>
      <button
        type="button"
        onClick={() => dialog.current?.openCreate(props.draft)}
      >
        Open draft
      </button>
      <button
        type="button"
        onClick={() => dialog.current?.openEdit(props.editWith!)}
      >
        Open edit
      </button>
      <RuleDialog
        ref={dialog}
        today={TODAY}
        onOpenChange={setOpen}
        categories={categories}
        onCreate={props.onCreate}
        onUpdate={props.onUpdate}
      />
      <output data-testid="open-state">{open ? 'open' : 'closed'}</output>
    </div>
  )
}

function renderDialog(
  props: Partial<Omit<HarnessProps, 'onCreate' | 'onUpdate'>> & {
    onCreate?: (value: unknown) => Promise<void>
    onUpdate?: (changes: unknown) => Promise<void>
  } = {},
) {
  const onCreate = vi
    .fn<(value: unknown) => Promise<void>>()
    .mockResolvedValue(undefined)
  const onUpdate = vi
    .fn<(changes: unknown) => Promise<void>>()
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

/** Fills everything but the dates so the field under test is isolated. */
async function fillValidDraft(dialog: Locator) {
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Gym')
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('1,250.50')
  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(EXPENSE_ID)
}

test('create validates the raw amount: empty, negative, zero and 3 decimals', async () => {
  const { onCreate } = renderDialog()

  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'New recurring rule' })
  await expect.element(dialog).toBeVisible()
  // AC5.7 copy sits right under the title.
  await expect
    .element(dialog.getByText(/past due dates are not filled in/))
    .toBeVisible()

  // Submitting an empty draft reports on the fields.
  await dialog.getByRole('button', { name: 'Create rule' }).click()
  await expect.element(dialog.getByText('Enter a title.')).toBeVisible()

  const amount = dialog.getByRole('textbox', { name: 'Amount' })
  const title = dialog.getByRole('textbox', { name: 'Title' })
  await amount.fill('-5')
  await title.click() // blurs the amount field
  await expect
    .element(dialog.getByText('The amount must be positive.'))
    .toBeVisible()

  await amount.fill('0')
  await title.click()
  await expect
    .element(dialog.getByText('Enter an amount greater than zero.'))
    .toBeVisible()

  await amount.fill('12.345')
  await title.click()
  await expect
    .element(dialog.getByText('Use at most 2 decimals.'))
    .toBeVisible()

  expect(onCreate).not.toHaveBeenCalled()
})

test('end date ≥ start: earlier days are disabled, a valid draft submits paise', async () => {
  const { onCreate } = renderDialog()

  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'New recurring rule' })
  await fillValidDraft(dialog)

  // The start date defaults to the server-provided today (2026-06-15).
  const start = dialog.getByRole('textbox', { name: /Start date/ })
  await expect.element(start).toHaveValue('2026-06-15')
  await start.click()
  const startPanel = dialog.getByRole('dialog', { name: /Choose a date/ })
  await expect.element(startPanel).toBeVisible()
  await startPanel.getByRole('button', { name: '2026-06-10' }).click()
  await expect.element(start).toHaveValue('2026-06-10')
  await expect.element(startPanel).not.toBeInTheDocument()

  // The end picker disables every day before the start (end ≥ start).
  const end = dialog.getByRole('textbox', { name: /End date/ })
  await end.click()
  const endPanel = dialog.getByRole('dialog', { name: /Choose a date/ })
  await expect.element(endPanel).toBeVisible()
  await expect
    .element(endPanel.getByRole('button', { name: '2026-06-05' }))
    .toBeDisabled()
  await endPanel.getByRole('button', { name: '2026-06-30' }).click()
  await expect.element(end).toHaveValue('2026-06-30')

  await dialog.getByRole('button', { name: 'Create rule' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledWith({
    kind: 'expense',
    title: 'Gym',
    amountMinor: 125050,
    currency: 'INR',
    categoryId: EXPENSE_ID,
    frequency: 'monthly',
    startDate: '2026-06-10',
    endDate: '2026-06-30',
  })
})

test('edit warns about no backfill, keeps kind fixed, and submits only changes', async () => {
  const { onUpdate } = renderDialog({
    editWith: ruleRow({
      endDate: '2026-12-31',
      notes: 'Increase each year',
    }),
  })

  await page.getByRole('button', { name: 'Open edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit rule' })
  // AC5.6 copy.
  await expect
    .element(dialog.getByText(/Schedule changes never backfill/))
    .toBeVisible()
  await expect
    .element(dialog.getByRole('radio', { name: 'expense' }))
    .toBeDisabled()
  await expect
    .element(dialog.getByRole('textbox', { name: 'Amount' }))
    .toHaveValue('2500')

  await dialog.getByRole('textbox', { name: 'Title' }).fill('Rent (new)')
  await dialog.getByRole('button', { name: 'Save changes' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onUpdate).toHaveBeenCalledTimes(1)
  expect(onUpdate).toHaveBeenCalledWith({ id: 'rule-1', title: 'Rent (new)' })
})

test('a Make-recurring draft prefills the form and warns when already recurring', async () => {
  const { onCreate } = renderDialog({
    draft: {
      transactionId: 'txn-1',
      kind: 'income',
      amountMinor: 500000,
      currency: 'INR',
      categoryId: INCOME_ID,
      title: 'Studio rent share',
      date: '2026-06-01',
      isRecurring: true,
    },
  })

  await page.getByRole('button', { name: 'Open draft' }).click()
  const dialog = page.getByRole('dialog', { name: 'New recurring rule' })
  await expect
    .element(dialog.getByText(/posted by a recurring rule/))
    .toBeVisible()
  await expect
    .element(dialog.getByRole('textbox', { name: 'Title' }))
    .toHaveValue('Studio rent share')
  await expect
    .element(dialog.getByRole('textbox', { name: 'Amount' }))
    .toHaveValue('5000')
  // The start date defaults to the server-provided today, not the
  // transaction's past date — rules never backfill.
  await expect
    .element(dialog.getByRole('textbox', { name: /Start date/ }))
    .toHaveValue(TODAY)

  await dialog
    .getByRole('combobox', { name: 'Category' })
    .selectOptions(INCOME_ID)
  await dialog.getByRole('button', { name: 'Create rule' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onCreate).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'income', amountMinor: 500000 }),
  )
})
