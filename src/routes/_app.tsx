import { Outlet, createFileRoute } from '@tanstack/react-router'

import { AppShell } from '../components/app-shell'

/**
 * Shared frame for the main destinations. Phase 1 moves this layout under auth
 * (renaming it to `_authed` and adding the guard); the pages below stay unchanged.
 */
export const Route = createFileRoute('/_app')({
  component: AppLayout,
})

function AppLayout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  )
}
