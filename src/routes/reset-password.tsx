import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { ResetPasswordForm } from '../features/auth/components/reset-password-form'
import { StatusHero } from '../features/auth/components/status-hero'
import { authCallbackSearch } from '../features/auth/client/auth-schema'
import { redirectSignedIn } from '../features/auth/client/route-session'

export const Route = createFileRoute('/reset-password')({
  beforeLoad: ({ search }) => {
    if (!search.token) return redirectSignedIn()
  },
  validateSearch: zodValidator(authCallbackSearch),
  component: ResetPasswordPage,
})

function ResetPasswordPage() {
  const { token, error } = Route.useSearch()
  const navigate = useNavigate()

  if (error || !token) {
    // The email link failed server-side and redirected here with
    // `?error=INVALID_TOKEN`, or someone opened the page directly (AC1.6).
    return (
      <AuthCard>
        <StatusHero
          tone="error"
          title="This link didn't work"
          action={
            <Link
              to="/forgot-password"
              className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
            >
              Request a new link
            </Link>
          }
        >
          That reset link is invalid or has expired — they are single-use and
          last one hour.
        </StatusHero>
      </AuthCard>
    )
  }

  return (
    <AuthCard>
      <AuthTitle eyebrow="Last step">Set a new password</AuthTitle>
      <p className="-mt-2 text-sm leading-relaxed text-base-content/70">
        Choose a new password for your account. You'll sign in with it next —
        and any other signed-in sessions are signed out.
      </p>
      <ResetPasswordForm
        token={token}
        onReset={() =>
          void navigate({ to: '/login', search: { reset: 'done' } })
        }
      />
    </AuthCard>
  )
}
