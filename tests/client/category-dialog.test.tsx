import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'

import { CategoryDialog } from '../../src/features/categories/components/category-dialog'
import type {
  CategoryDto,
  CreateCategoryInput,
} from '../../src/features/categories/schema'

afterEach(cleanup)

const savedCategory: CategoryDto = {
  id: 'seeded-rent',
  kind: 'expense',
  name: 'Rent',
  color: '#123456',
  icon: 'legacy-rent',
  isFixed: true,
  isArchived: false,
  isSeed: true,
  isInvestment: false,
  sortOrder: 3,
  createdAt: '2026-06-15T10:30:00.000Z',
  updatedAt: '2026-06-15T10:30:00.000Z',
}

test('creates an expense with the entered name, appearance and expense flags', async () => {
  const onSave =
    vi.fn<(value: CreateCategoryInput | Partial<CreateCategoryInput>) => void>()
  render(<CategoryDialog kind="expense" onSave={onSave} />)

  const trigger = page.getByRole('button', { name: 'Add category' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Add category' })
  const name = dialog.getByRole('textbox', { name: 'Name' })
  await expect.element(name).toHaveFocus()
  await name.fill('  Kids  ')
  await dialog
    .getByRole('group', { name: 'Color' })
    .getByRole('radio', { name: 'Teal' })
    .click()
  await dialog.getByRole('combobox', { name: 'Icon' }).selectOptions('gift')
  const preview = dialog.getByRole('group', { name: 'Category preview' })
  await expect.element(preview.getByText('Kids')).toBeInTheDocument()
  await expect
    .element(preview.getByText('Icon: Gift, color: #14b8a6'))
    .toBeInTheDocument()
  await expect
    .element(preview.getByText('Variable expense'))
    .toBeInTheDocument()
  await dialog.getByRole('checkbox', { name: 'Fixed expense' }).click()
  await expect.element(preview.getByText('Fixed expense')).toBeInTheDocument()
  await dialog.getByRole('checkbox', { name: 'Investment expense' }).click()
  await dialog.getByRole('button', { name: 'Add category' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(onSave).toHaveBeenCalledWith({
    kind: 'expense',
    name: 'Kids',
    color: '#14b8a6',
    icon: 'gift',
    isFixed: true,
    isInvestment: true,
  })
  await expect.element(trigger).toHaveFocus()
})

test('prepopulates a seeded category and submits only the changed fields', async () => {
  const onSave =
    vi.fn<(value: CreateCategoryInput | Partial<CreateCategoryInput>) => void>()
  render(
    <CategoryDialog kind="expense" category={savedCategory} onSave={onSave} />,
  )

  const trigger = page.getByRole('button', { name: 'Edit Rent' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Edit category' })
  const name = dialog.getByRole('textbox', { name: 'Name' })
  const fixed = dialog.getByRole('checkbox', { name: 'Fixed expense' })
  const colors = dialog.getByRole('group', { name: 'Color' })

  await expect.element(name).toHaveValue('Rent')
  await expect
    .element(colors.getByRole('radio', { name: 'Saved color' }))
    .toBeChecked()
  await expect
    .element(dialog.getByRole('combobox', { name: 'Icon' }))
    .toHaveValue('legacy-rent')
  await expect.element(fixed).toBeChecked()

  await name.fill('Housing')
  await colors.getByRole('radio', { name: 'Violet' }).click()
  await fixed.click()
  await dialog.getByRole('button', { name: 'Save changes' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onSave).toHaveBeenCalledTimes(1)
  // Unchanged fields (including the saved legacy icon) are omitted, so a
  // concurrent edit elsewhere can never be silently reverted by this dialog.
  expect(onSave).toHaveBeenCalledWith({
    name: 'Housing',
    color: '#8b5cf6',
    isFixed: false,
  })
  await expect.element(trigger).toHaveFocus()
})

test('a no-op edit closes without submitting', async () => {
  const onSave = vi.fn()
  render(
    <CategoryDialog kind="expense" category={savedCategory} onSave={onSave} />,
  )

  await page.getByRole('button', { name: 'Edit Rent' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit category' })
  await dialog.getByRole('button', { name: 'Save changes' }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(onSave).not.toHaveBeenCalled()
})

test.each([
  { label: 'an empty name', value: '', error: 'Enter a name.' },
  { label: 'a whitespace-only name', value: '   ', error: 'Enter a name.' },
  {
    label: 'a name over 40 characters',
    value: 'x'.repeat(41),
    error: 'Use 40 characters or fewer.',
  },
])('blocks submission with $label', async ({ value, error }) => {
  const onSave = vi.fn()
  render(<CategoryDialog kind="expense" onSave={onSave} />)

  await page.getByRole('button', { name: 'Add category' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add category' })
  const name = dialog.getByRole('textbox', { name: 'Name' })
  if (value) await name.fill(value)
  await dialog.getByRole('button', { name: 'Add category' }).click()

  await expect.element(dialog.getByRole('alert')).toHaveTextContent(error)
  await expect.element(name).toHaveAccessibleDescription(error)
  await expect.element(name).toHaveAttribute('aria-invalid', 'true')
  await expect.element(dialog).toBeVisible()
  expect(onSave).not.toHaveBeenCalled()
})

test('shows a mapped server error on Name, keeps the draft, and allows correction', async () => {
  const fieldMessage = 'You already have an expense category named “Kids”.'
  const onSave = vi
    .fn<
      (
        value: CreateCategoryInput | Partial<CreateCategoryInput>,
      ) => Promise<void>
    >()
    .mockRejectedValueOnce(
      Response.json(
        {
          code: 'CONFLICT',
          message: fieldMessage,
          requestId: 'test-request',
          fieldErrors: { name: fieldMessage },
        },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(undefined)
  render(<CategoryDialog kind="expense" onSave={onSave} />)

  await page.getByRole('button', { name: 'Add category' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add category' })
  const name = dialog.getByRole('textbox', { name: 'Name' })
  const fixed = dialog.getByRole('checkbox', { name: 'Fixed expense' })
  const submit = dialog.getByRole('button', { name: 'Add category' })
  await name.fill('Kids')
  await fixed.click()
  await submit.click()

  await expect
    .element(dialog.getByRole('alert'))
    .toHaveTextContent(fieldMessage)
  await expect.element(name).toHaveAccessibleDescription(fieldMessage)
  await expect.element(name).toHaveAttribute('aria-invalid', 'true')
  await expect.element(name).toHaveFocus()
  await expect.element(name).toHaveValue('Kids')
  await expect.element(fixed).toBeChecked()
  expect(onSave).toHaveBeenCalledTimes(1)

  await name.fill('Childcare')
  await expect.element(dialog.getByRole('alert')).not.toBeInTheDocument()
  await submit.click()
  await expect.element(dialog).not.toBeInTheDocument()
  expect(onSave).toHaveBeenCalledTimes(2)
  expect(onSave).toHaveBeenLastCalledWith({
    kind: 'expense',
    name: 'Childcare',
    color: '#3b82f6',
    icon: 'tag',
    isFixed: true,
    isInvestment: false,
  })
})

test('Cancel and Escape discard the income draft and restore focus to the trigger', async () => {
  const onSave = vi.fn()
  render(<CategoryDialog kind="income" onSave={onSave} />)
  const trigger = page.getByRole('button', { name: 'Add category' })
  const dialog = page.getByRole('dialog', { name: 'Add category' })
  const name = dialog.getByRole('textbox', { name: 'Name' })

  await trigger.click()
  await expect
    .element(dialog.getByRole('checkbox', { name: 'Fixed expense' }))
    .not.toBeInTheDocument()
  await name.fill('Unsaved salary')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect.element(dialog).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()

  await trigger.click()
  await expect.element(name).toHaveValue('')
  await name.fill('Unsaved freelance')
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()

  await trigger.click()
  await expect.element(name).toHaveValue('')
  expect(onSave).not.toHaveBeenCalled()
})
