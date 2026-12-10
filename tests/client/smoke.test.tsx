import { ChartLine } from 'lucide-react'
import { afterEach, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { EmptyState } from '../../src/components/empty-state'
import { Money } from '../../src/components/money'

afterEach(cleanup)

test('EmptyState renders its title, body and icon visibly', () => {
  render(
    <EmptyState
      icon={ChartLine}
      title="No goals yet"
      body="Create your first goal to start saving."
    />,
  )

  const heading = screen.getByRole('heading', { name: 'No goals yet' })
  // In browser mode, a non-zero box means the element is actually visible.
  expect(heading.getBoundingClientRect().width).toBeGreaterThan(0)
  expect(
    screen.getByText('Create your first goal to start saving.'),
  ).toBeTruthy()
})

test('Money renders an already-formatted string exactly, with tabular numerals', () => {
  render(<Money value="₹1,20,000.50" />)

  const money = screen.getByText('₹1,20,000.50')
  expect(money).toBeTruthy()
  expect(money.className).toContain('tabular-nums')
})
