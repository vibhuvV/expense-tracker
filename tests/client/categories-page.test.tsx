import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { ReactNode } from 'react'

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
