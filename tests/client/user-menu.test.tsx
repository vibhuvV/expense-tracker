import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { UserMenu } from '../../src/components/user-menu'

// The component only needs a session to render and signOut for its single
// action; the session hook is stubbed so no auth RPC runs.
vi.mock('../../src/features/auth/client/auth-client', () => ({
  authClient: {
    useSession: () => ({
      data: {
        user: { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com' },
      },
      isPending: false,
      error: null,
    }),
    signOut: vi.fn().mockResolvedValue(undefined),
  },
}))

// The menu triggers navigation after sign-out; no router in this test.
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn().mockResolvedValue(undefined),
}))

afterEach(cleanup)

test('the popover offers sign out only — no Account entry (owner fix #1)', async () => {
  const { container } = render(<UserMenu />)

  await page.getByRole('button', { name: 'Account menu' }).click()
  const menu = page.getByRole('menu', { name: 'Account' })
  await expect.element(menu).toBeVisible()

  // Exactly one action: Sign out. The sidebar and the mobile More sheet own
  // the /settings link now.
  const items = [...container.querySelectorAll('[role="menuitem"]')]
  expect(items.length).toBe(1)
  expect(items[0]!.textContent).toContain('Sign out')
  expect(items[0]!.tagName).toBe('BUTTON')
  // No links (and specifically no settings link) inside the popover.
  expect(container.querySelector('a')).toBeNull()
})
