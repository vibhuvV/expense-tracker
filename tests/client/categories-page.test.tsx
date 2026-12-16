import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { ReactNode } from 'react'

import { listCategories } from '../../src/features/categories/server/functions'
import { defaultCategories } from '../../src/features/categories/defaults'
import { CategoriesPage } from '../../src/features/categories/components/categories-page'

// Server-function chains are mocked out so the Start server graph never
// loads; this test only exercises the page's own composition.
vi.mock('../../src/features/categories/server/functions', () => ({
  listCategories: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  deleteCategory: vi.fn(),
  archiveCategory: vi.fn(),
  unarchiveCategory: vi.fn(),
  reorderCategories: vi.fn(),
}))

// Router links are supplied by the route in the app; the mock keeps the
// anchor reachable (and its href assertable) without a router instance.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}))

afterEach(cleanup)

function renderPage() {
  vi.mocked(listCategories).mockResolvedValue(
    defaultCategories
      .filter(({ kind }) => kind === 'expense')
      .slice(0, 3)
      .map((row) => ({
        ...row,
        id: String(row.sortOrder),
        isSeed: true,
        isInvestment: row.isInvestment ?? false,
        isArchived: row.name === 'Rent',
        createdAt: '2026-06-15T10:30:00.000Z',
        updatedAt: '2026-06-15T10:30:00.000Z',
      })),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  render(
    <QueryClientProvider client={client}>
      <CategoriesPage userId="user-1" kind="expense" onKindChange={vi.fn()} />
    </QueryClientProvider>,
  )
}

test('the page offers a labelled back-to-settings link (owner fix #3)', async () => {
  renderPage()

  const back = page.getByRole('link', { name: 'Back to settings' })
  await expect.element(back).toBeVisible()
  expect(back.element().getAttribute('href')).toBe('/settings')
})

test('groups categories by status and keeps row actions accessible', async () => {
  renderPage()
  const active = page.getByRole('region', { name: 'Active' })
  const archived = page.getByRole('region', { name: 'Archived' })
  await expect.element(active.getByText('2', { exact: true })).toBeVisible()
  await expect.element(archived.getByText('1', { exact: true })).toBeVisible()

  const first = active.getByRole('article', { name: 'Food & Dining' })
  await expect
    .element(first.getByRole('button', { name: 'Move Food & Dining up' }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect
    .element(first.getByRole('button', { name: 'Archive Food & Dining' }))
    .toBeVisible()
  await expect
    .element(archived.getByRole('button', { name: 'Restore Rent' }))
    .toBeVisible()

  await first.getByRole('button', { name: 'Delete Food & Dining' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete category' })
  await expect.element(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect
    .element(first.getByRole('button', { name: 'Delete Food & Dining' }))
    .toHaveFocus()
})
