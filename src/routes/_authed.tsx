import { useEffect } from 'react'
import {
  Outlet,
  createFileRoute,
  redirect,
  useRouter,
} from '@tanstack/react-router'

import { AppShell } from '../components/app-shell'
import { authClient } from '../features/auth/client/auth-client'
import { hasRouteSession } from '../features/auth/client/route-session'

// Check the cookie before child loaders run, including on direct requests.
// The subscribed layout also reacts to sign-out while a page is mounted.
export const Route = createFileRoute('/_authed')({
  beforeLoad: async ({ location }) => {
    if (!(await hasRouteSession())) {
      throw redirect({ to: '/login', search: { redirect: location.href } })
    }
  },
  component: AuthedLayout,
})

function AuthedLayout() {
  const router = useRouter()
  const { data: session, isPending } = authClient.useSession()

  useEffect(() => {
    // Explicit sign-out already navigates to login. Don't wrap that URL
    // in another redirect while the outgoing layout is still mounted.
    if (isPending || session || router.state.location.pathname === '/login')
      return
    void router.navigate({
      to: '/login',
      search: { redirect: router.state.location.href },
    })
  }, [isPending, session, router])

  if (isPending || !session) {
    return (
      <div
        className="flex min-h-dvh items-center justify-center"
        aria-busy="true"
        aria-live="polite"
      >
        <span
          className="loading loading-spinner loading-lg text-primary"
          aria-hidden="true"
        />
        <span className="sr-only">Checking your session…</span>
      </div>
    )
  }

  return (
    <AppShell>
      <Outlet />
    </AppShell>
  )
}
