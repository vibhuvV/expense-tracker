import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { MailCheck } from 'lucide-react'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { ForgotPasswordForm } from '../features/auth/components/forgot-password-form'

export const Route = createFileRoute('/forgot-password')({
  component: ForgotPasswordPage,
})

function ForgotPasswordPage() {
  const [requested, setRequested] = useState(false)

  if (requested) {
    return (
      <AuthCard>
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <MailCheck aria-hidden="true" className="size-10 text-primary" />
          <AuthTitle>Check your inbox</AuthTitle>
          {/* Enumeration safety (AC1.6): this message never depends on
              whether the address has an account. */}
          <p className="text-sm text-base-content/70">
            If that address has an account, a reset link is on its way. The link
            is single-use and valid for one hour.
          </p>
          <Link to="/login" className="btn btn-primary w-full">
            Back to sign in
          </Link>
        </div>
      </AuthCard>
    )
  }

  return (
    <AuthCard>
      <AuthTitle>Reset your password</AuthTitle>
      <p className="text-sm text-base-content/70">
        Enter your email address and we'll send you a reset link.
      </p>
      <ForgotPasswordForm onRequested={() => setRequested(true)} />
      <p className="text-sm text-base-content/70">
        Remembered it?{' '}
        <Link to="/login" className="link link-primary">
          Sign in
        </Link>
      </p>
    </AuthCard>
  )
}
