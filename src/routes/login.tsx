import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { CircleCheck } from 'lucide-react'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { GoogleButton } from '../features/auth/components/google-button'
import { LoginForm } from '../features/auth/components/login-form'
import { useAppConfig } from '../features/auth/client/app-config'
import { loginSearch } from '../features/auth/client/auth-schema'

export const Route = createFileRoute('/login')({
  validateSearch: zodValidator(loginSearch),
  component: LoginPage,
})

function LoginPage() {
  const { redirect, reset } = Route.useSearch()
  const navigate = useNavigate()
  const { googleEnabled } = useAppConfig()

  // AC1.5: continue to the original destination. The search-param validator
  // already confined `redirect` to same-origin paths (or undefined).
  const continueTo = redirect ?? '/dashboard'

  return (
    <AuthCard>
      <AuthTitle>Sign in</AuthTitle>

      {reset === 'done' && (
        <div role="status" className="alert alert-success text-sm">
          <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
          <span>Password updated — sign in with your new password.</span>
        </div>
      )}

      <LoginForm onSignedIn={() => void navigate({ href: continueTo })} />

      {googleEnabled && (
        <>
          <div className="divider my-0 text-xs text-base-content/60">or</div>
          <GoogleButton callbackURL={continueTo} />
        </>
      )}

      <div className="space-y-1 text-sm text-base-content/70">
        <p>
          New here?{' '}
          <Link to="/signup" className="link link-primary">
            Create an account
          </Link>
        </p>
        <p>
          <Link to="/forgot-password" className="link">
            Forgot your password?
          </Link>
        </p>
      </div>
    </AuthCard>
  )
}
