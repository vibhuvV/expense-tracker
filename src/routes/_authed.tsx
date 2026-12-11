import { useEffect } from 'react'
import {
  Outlet,
  createFileRoute,
  redirect,
  useRouter,
} from '@tanstack/react-router'

import { AppShell } from '../components/app-shell'
import { authClient } from '../features/auth/client/auth-client'

/**
 * Signed-in frame (AC1.5). The session is checked in two places on purpose:
 *
 * - `beforeLoad` runs for every CLIENT-side navigation and redirect before
 *   anything renders. It must skip SSR: the relative-base auth client cannot
 *   see the request cookies there (and routes never import src/server), so
 *   during SSR the component below answers instead.
 * - The component uses the shared `useSession` store: while the session is
 *   unsettled it renders a plain spinner — never the shell — so a signed-out
 *   visitor neither flashes protected content nor sees an empty frame. This
 *   also covers the initial page load, where hydrated SSR state can skip
 *   beforeLoad entirely.
 *
 * The redirect target is the full current href, so signing in returns the
 * visitor to the page they asked for (`?redirect=` is validated on /login —
 * same-origin paths only).
 */
export const Route = createFileRoute('/_authed')({
  beforeLoad: async ({ location }) => {
    if (import.meta.env.SSR) return
    const { data } = await authClient.getSession()
    if (!data) {
      throw redirect({ to: '/login', search: { redirect: location.href } })
    }
  },
  component: AuthedLayout,
})

function AuthedLayout() {
  const router = useRouter()
  const { data: session, isPending } = authClient.useSession()

  useEffect(() => {
    if (isPending || session) return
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
