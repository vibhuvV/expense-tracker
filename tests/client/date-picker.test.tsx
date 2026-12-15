import { cleanup, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'

import { DatePicker } from '../../src/components/date-picker'

// Mirror the dialog tests: pin any open dialog static so content growth
// never shifts click targets out from under the pointer.
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(cleanup)

const TODAY = '2026-06-15'

/**
 * A field-like harness: the value lives in state (the dialogs own theirs
 * through TanStack Form) and every change is recorded.
 */
function Harness(props: {
  value?: string
  min?: string
  max?: string
  onChange: (iso: string) => void
}) {
  const [value, setValue] = useState(props.value ?? '2026-06-15')
  return (
    <div>
      <DatePicker
        id="test-date"
        label="Date"
        value={value}
        onChange={(iso) => {
          props.onChange(iso)
          setValue(iso)
        }}
        today={TODAY}
        min={props.min}
        max={props.max}
      />
    </div>
  )
}

function renderPicker(
  props: Partial<Omit<Parameters<typeof Harness>[0], 'onChange'>> = {},
) {
  const onChange = vi.fn<(iso: string) => void>()
  render(<Harness {...props} onChange={onChange} />)
  return { onChange }
}

test('clicking the field opens the grid, selecting a day emits ISO and closes', async () => {
  const { onChange } = renderPicker({ value: '2026-06-15' })
  const field = page.getByRole('textbox', { name: 'Date' })

  await expect.element(field).toHaveValue('2026-06-15')
  await field.click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })
  await expect.element(panel).toBeVisible()
  // The server's today carries an explicit ", today" accessible name.
  const todayButton = panel.getByRole('button', { name: '2026-06-15, today' })
  await expect.element(todayButton).toBeVisible()
  await expect.element(todayButton).toHaveFocus() // autoFocus lands on the selection

  await panel.getByRole('button', { name: '2026-06-20' }).click()
  await expect.element(panel).not.toBeInTheDocument()
  expect(onChange).toHaveBeenCalledTimes(1)
  // The boundary contract: ISO strings only, never a Date object.
  expect(onChange).toHaveBeenCalledWith('2026-06-20')
  await expect.element(field).toHaveValue('2026-06-20')
  // Focus returns to the field so keyboard users keep their flow.
  await expect.element(field).toHaveFocus()
})

test('Escape closes the panel and restores focus without emitting', async () => {
  const { onChange } = renderPicker()
  const field = page.getByRole('textbox', { name: 'Date' })
  await field.click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })
  await expect.element(panel).toBeVisible()

  await userEvent.keyboard('{Escape}')
  await expect.element(panel).not.toBeInTheDocument()
  await expect.element(field).toHaveFocus()
  expect(onChange).not.toHaveBeenCalled()
})

test('min disables earlier days but keeps the start itself pickable', async () => {
  // The min boundary sits away from the picker's "today" so the two
  // accessible names never collide (today's label carries ", today").
  const { onChange } = renderPicker({ value: '2026-07-01', min: '2026-06-20' })
  const field = page.getByRole('textbox', { name: 'Date' })
  await field.click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })

  // The grid opens on the picked month; step back to the min's month.
  await panel.getByRole('button', { name: 'Go to the Previous Month' }).click()
  const before = panel.getByRole('button', { name: '2026-06-10' })
  // Disabled days are not clickable (Playwright refuses, like a user's
  // browser would) — the constraint holds and nothing is emitted.
  await expect.element(before).toBeDisabled()
  expect(onChange).not.toHaveBeenCalled()

  const boundary = panel.getByRole('button', { name: '2026-06-20' })
  await expect.element(boundary).toBeEnabled()
  await boundary.click()
  expect(onChange).toHaveBeenCalledWith('2026-06-20')
})

test('max closes navigation beyond it and keeps the end itself pickable', async () => {
  const { onChange } = renderPicker({ value: '2026-06-20', max: '2026-06-30' })
  const field = page.getByRole('textbox', { name: 'Date' })
  await field.click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })

  // Navigation is bounded: the next month is out of reach entirely.
  await expect
    .element(panel.getByRole('button', { name: 'Go to the Next Month' }))
    .toBeDisabled()
  await panel.getByRole('button', { name: '2026-06-30' }).click()
  expect(onChange).toHaveBeenCalledWith('2026-06-30')
})

test('min alone leaves forward navigation open for years (no implicit year cap)', async () => {
  // Regression: with captionLayout="dropdown", react-day-picker v10 caps
  // navigation at endOfYear(today) when endMonth is unset — which welded
  // the month chevron shut for the rest of the year whenever a caller
  // bounded the picker from below (a goal's min=today in December could
  // not reach January). The component passes an explicit horizon instead.
  const { onChange } = renderPicker({ value: '2026-06-15', min: '2026-06-15' })
  const field = page.getByRole('textbox', { name: 'Date' })
  await field.click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })

  for (let i = 0; i < 7; i += 1) {
    await panel.getByRole('button', { name: 'Go to the Next Month' }).click()
  }
  // Seven months forward: January the next year is reachable and pickable.
  const day = panel.getByRole('button', { name: '2027-01-10' })
  await expect.element(day).toBeEnabled()
  await day.click()
  expect(onChange).toHaveBeenCalledWith('2027-01-10')
})

test('unbounded pickers still navigate forward past the current year', async () => {
  // Same library default, other side: with neither min nor max the implicit
  // endOfYear(today) cap hid all future months — the net-worth snapshot
  // field (schema permits future dates) could not reach them. The explicit
  // horizon keeps forward navigation open.
  const { onChange } = renderPicker()
  const field = page.getByRole('textbox', { name: 'Date' })
  await field.click()
  const panel = page.getByRole('dialog', { name: /Choose a date/ })

  for (let i = 0; i < 7; i += 1) {
    await panel.getByRole('button', { name: 'Go to the Next Month' }).click()
  }
  const day = panel.getByRole('button', { name: '2027-01-20' })
  await expect.element(day).toBeEnabled()
  await day.click()
  expect(onChange).toHaveBeenCalledWith('2027-01-20')
})
