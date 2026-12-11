import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { CircleX } from 'lucide-react'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { ResetPasswordForm } from '../features/auth/components/reset-password-form'
import { authCallbackSearch } from '../features/auth/client/auth-schema'

export const Route = createFileRoute('/reset-password')({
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
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <CircleX aria-hidden="true" className="size-10 text-error" />
          <AuthTitle>This link didn't work</AuthTitle>
          <p className="text-sm text-base-content/70">
            That reset link is invalid or has expired — they are single-use and
            last one hour.
          </p>
          <Link to="/forgot-password" className="btn btn-primary w-full">
            Request a new link
          </Link>
        </div>
      </AuthCard>
    )
  }

  return (
    <AuthCard>
      <AuthTitle>Set a new password</AuthTitle>
      <p className="text-sm text-base-content/70">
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
