/**
 * Email + password sign-in (AC1.4): wrong credentials show ONE generic
 * message, rate limiting gets its own notice, an unverified account is told
 * where the link went (Better Auth re-sends the verification email on that
 * exact attempt, so the message is true, and only for a correct password —
 * wrong credentials stay generic), and a thrown fetch surfaces the same
 * visible error instead of dying silently. Navigation after success is the
 * route's job via `onSignedIn`, keeping this component router-free.
 */
import { useState } from 'react'
import { useForm } from '@tanstack/react-form'

import { authClient } from '../client/auth-client'
import {
  emailSchema,
  loginSchema,
  passwordFieldSchema,
} from '../client/auth-schema'
import { firstErrorMessage } from './form-utils'
import { Lock, Mail } from 'lucide-react'
import { TextField } from './text-field'

interface LoginFormProps {
  /** Called once the session cookie is in place; the route then continues
   * to the validated `?redirect=` target (or the dashboard). */
  onSignedIn: () => void
}

/** One message for any thrown fetch — the UI never dies silently. */
const SERVER_UNREACHABLE =
  "We couldn't reach the server. Please check your connection and try again."

/** One generic message for every credential failure (AC1.4). */
function signInMessage(
  status: number | undefined,
  code: string | undefined,
): string {
  if (status === 429) {
    return 'Too many attempts — please wait a few minutes and try again.'
  }
  if (code === 'EMAIL_NOT_VERIFIED') {
    return 'Please verify your email first — we have just sent a fresh link to your inbox.'
  }
  return "That email or password isn't right."
}

export function LoginForm({ onSignedIn }: LoginFormProps) {
  const [leaving, setLeaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const form = useForm({
    defaultValues: { email: '', password: '' },
    validators: { onSubmit: loginSchema },
    // A click landing while a blur validation is still in flight used to hit
    // TanStack's silent `canSubmit` gate — no POST, no feedback, so users had
    // to press "Sign in" twice. Keeping `canSubmit` true routes every click
    // through submit-time validation instead: valid fields submit, invalid
    // ones show their errors.
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value }) => {
      setSubmitError(null)
      try {
        const { error } = await authClient.signIn.email({
          email: value.email,
          password: value.password,
        })
        if (error) {
          setSubmitError(signInMessage(error.status, error.code))
          return
        }
        setLeaving(true)
        onSignedIn()
      } catch {
        // A thrown fetch (network drop, non-JSON response) must not fail
        // silently — say something instead of leaving the button dead.
        setLeaving(false)
        setSubmitError(SERVER_UNREACHABLE)
      }
    },
  })

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
    >
      {submitError && (
        <div role="alert" className="auth-fade alert alert-error text-sm">
          <span>{submitError}</span>
        </div>
      )}

      <form.Field name="email" validators={{ onBlur: emailSchema }}>
        {(field) => (
          <TextField
            id="login-email"
            label="Email"
            type="email"
            autoComplete="email"
            icon={Mail}
            value={field.state.value}
            onValueChange={(value) => field.setValue(value)}
            onBlur={field.handleBlur}
            error={firstErrorMessage(field.state.meta.errors)}
          />
        )}
      </form.Field>

      <form.Field name="password" validators={{ onBlur: passwordFieldSchema }}>
        {(field) => (
          <TextField
            id="login-password"
            label="Password"
            type="password"
            autoComplete="current-password"
            icon={Lock}
            value={field.state.value}
            onValueChange={(value) => field.setValue(value)}
            onBlur={field.handleBlur}
            error={firstErrorMessage(field.state.meta.errors)}
          />
        )}
      </form.Field>

      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(pending) => (
          <button
            type="submit"
            className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
            disabled={pending || leaving}
          >
            {(pending || leaving) && (
              <span className="loading loading-spinner" aria-hidden="true" />
            )}
            {leaving ? 'Opening your account…' : 'Sign in'}
          </button>
        )}
      </form.Subscribe>
    </form>
  )
}
