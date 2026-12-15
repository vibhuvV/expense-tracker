import { Link, createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { CircleCheck } from 'lucide-react'

import { AuthCard, AuthTitle } from '../features/auth/components/auth-card'
import { GoogleButton } from '../features/auth/components/google-button'
import { LoginForm } from '../features/auth/components/login-form'
import { useAppConfig } from '../features/auth/client/app-config'
import { loginSearch } from '../features/auth/client/auth-schema'
import { redirectSignedIn } from '../features/auth/client/route-session'

export const Route = createFileRoute('/login')({
  beforeLoad: redirectSignedIn,
  validateSearch: zodValidator(loginSearch),
  component: LoginPage,
})

function LoginPage() {
  const { redirect, reset } = Route.useSearch()
  const { googleEnabled } = useAppConfig()

  // AC1.5: continue to the original destination. The search-param validator
  // already confined `redirect` to same-origin paths (or undefined).
  const continueTo = redirect ?? '/dashboard'

  return (
    <AuthCard>
      <AuthTitle eyebrow="Welcome back">Sign in</AuthTitle>

      {reset === 'done' && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-success/25 bg-success/10 px-3.5 py-3 text-sm text-success"
        >
          <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>Password updated — sign in with your new password.</span>
        </div>
      )}

      {/* Start a new document with the issued cookie. A stale anonymous
          client session must never bounce the protected layout back here. */}
      <LoginForm onSignedIn={() => window.location.replace(continueTo)} />

      {googleEnabled && (
        <>
          <div className="divider my-0 text-[11px] font-medium tracking-[0.2em] text-base-content/50 uppercase">
            or
          </div>
          <GoogleButton callbackURL={continueTo} />
        </>
      )}

      <div className="space-y-2 border-t border-base-300/60 pt-5 text-center text-sm text-base-content/70">
        <p>
          New here?{' '}
          <Link to="/signup" className="link link-primary font-medium">
            Create an account
          </Link>
        </p>
        <p>
          <Link to="/forgot-password" className="link link-hover">
            Forgot your password?
          </Link>
        </p>
      </div>
    </AuthCard>
  )
}
