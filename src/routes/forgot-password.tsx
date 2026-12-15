import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { ForgotPasswordForm } from '../features/auth/components/forgot-password-form'
import { StatusHero } from '../features/auth/components/status-hero'
import { redirectSignedIn } from '../features/auth/client/route-session'

export const Route = createFileRoute('/forgot-password')({
  beforeLoad: redirectSignedIn,
  component: ForgotPasswordPage,
})

function ForgotPasswordPage() {
  const [requested, setRequested] = useState(false)

  if (requested) {
    return (
      <AuthCard>
        <StatusHero
          tone="info"
          title="Check your inbox"
          action={
            <Link
              to="/login"
              className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
            >
              Back to sign in
            </Link>
          }
        >
          {/* Enumeration safety (AC1.6): this message never depends on
              whether the address has an account. */}
          If that address has an account, a reset link is on its way. The link
          is single-use and valid for one hour.
        </StatusHero>
      </AuthCard>
    )
  }

  return (
    <AuthCard>
      <AuthTitle eyebrow="Password help">Reset your password</AuthTitle>
      <p className="-mt-2 text-sm leading-relaxed text-base-content/70">
        Enter your email address and we'll send you a reset link.
      </p>
      <ForgotPasswordForm onRequested={() => setRequested(true)} />
      <p className="border-t border-base-300/60 pt-5 text-center text-sm text-base-content/70">
        Remembered it?{' '}
        <Link to="/login" className="link link-primary font-medium">
          Sign in
        </Link>
      </p>
    </AuthCard>
  )
}
