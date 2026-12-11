import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { MailCheck } from 'lucide-react'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { SignupForm } from '../features/auth/components/signup-form'
import { useAppConfig } from '../features/auth/client/app-config'

export const Route = createFileRoute('/signup')({
  component: SignupPage,
})

function SignupPage() {
  const { signupsEnabled, isPending } = useAppConfig()
  const [signedUp, setSignedUp] = useState(false)

  // AC1.8: while the config is unsettled the safe default is a form; if the
  // endpoint reports sign-ups closed, no form is offered at all (the sign-up
  // endpoint enforces the same rule independently).
  if (!isPending && !signupsEnabled) {
    return (
      <AuthCard>
        <AuthTitle>Sign-ups are closed</AuthTitle>
        <div role="status" className="alert text-sm">
          <span>
            New accounts can't be created right now. If you already have an
            account, you can still sign in.
          </span>
        </div>
        <Link to="/login" className="btn btn-primary w-full">
          Sign in
        </Link>
      </AuthCard>
    )
  }

  if (signedUp) {
    return (
      <AuthCard>
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <MailCheck aria-hidden="true" className="size-10 text-primary" />
          <AuthTitle>Check your email to verify</AuthTitle>
          <p className="text-sm text-base-content/70">
            We sent a verification link to your address. Confirm it there, then
            come back to sign in. The link is valid for one hour.
          </p>
          {import.meta.env.DEV && (
            <p className="text-xs text-base-content/50">
              Dev tip: with the console mailer the link is printed to the server
              log; in tests it is written to the mail outbox file.
            </p>
          )}
          <Link to="/login" className="btn btn-primary w-full">
            Go to sign in
          </Link>
        </div>
      </AuthCard>
    )
  }

  return (
    <AuthCard>
      <AuthTitle>Create your account</AuthTitle>
      <SignupForm onSignedUp={() => setSignedUp(true)} />
      <p className="text-sm text-base-content/70">
        Already have an account?{' '}
        <Link to="/login" className="link link-primary">
          Sign in
        </Link>
      </p>
    </AuthCard>
  )
}
