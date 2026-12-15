import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Info } from 'lucide-react'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { SignupForm } from '../features/auth/components/signup-form'
import { StatusHero } from '../features/auth/components/status-hero'
import { useAppConfig } from '../features/auth/client/app-config'
import { redirectSignedIn } from '../features/auth/client/route-session'

export const Route = createFileRoute('/signup')({
  beforeLoad: redirectSignedIn,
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
        <StatusHero
          tone="info"
          icon={Info}
          title="Sign-ups are closed"
          action={
            <Link
              to="/login"
              className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
            >
              Sign in
            </Link>
          }
        >
          New accounts can't be created right now. If you already have an
          account, you can still sign in.
        </StatusHero>
      </AuthCard>
    )
  }

  if (signedUp) {
    return (
      <AuthCard>
        <StatusHero
          tone="info"
          title="Check your email to verify"
          action={
            <Link
              to="/login"
              className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
            >
              Go to sign in
            </Link>
          }
        >
          We sent a verification link to your address. Confirm it there, then
          come back to sign in. The link is valid for one hour.
          {import.meta.env.DEV && (
            <span className="mt-2 block text-xs text-base-content/50">
              Dev tip: with the console mailer the link is printed to the server
              log; in tests it is written to the mail outbox file.
            </span>
          )}
        </StatusHero>
      </AuthCard>
    )
  }

  return (
    <AuthCard>
      <AuthTitle eyebrow="Start tracking in minutes">
        Create your account
      </AuthTitle>
      <SignupForm onSignedUp={() => setSignedUp(true)} />
      <p className="border-t border-base-300/60 pt-5 text-center text-sm text-base-content/70">
        Already have an account?{' '}
        <Link to="/login" className="link link-primary font-medium">
          Sign in
        </Link>
      </p>
    </AuthCard>
  )
}
