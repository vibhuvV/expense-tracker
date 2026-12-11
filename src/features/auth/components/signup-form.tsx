/**
 * Email + password sign-up form (AC1.1). Validation is client-side Zod; the
 * server enforces the same policy inside Better Auth. On success the page
 * shows "Check your email to verify" — sign-up never signs the user in
 * (requireEmailVerification). The just-registered address is remembered so
 * the verify-email page can offer a resend.
 *
 * An already-registered email returns the SAME response as a fresh sign-up
 * (AC1.2, enumeration safety) — there is deliberately no duplicate-email
 * error branch here.
 */
import { useState } from 'react'
import { useForm } from '@tanstack/react-form'

import {
  authClient,
  rememberPendingVerificationEmail,
} from '../client/auth-client'
import {
  emailSchema,
  nameSchema,
  passwordSchema,
  signupSchema,
} from '../client/auth-schema'
import { firstErrorMessage } from './form-utils'
import { Lock, Mail, User } from 'lucide-react'
import { TextField } from './text-field'

interface SignupFormProps {
  onSignedUp: () => void
}

/** One message for any thrown fetch — the UI never dies silently. */
const SERVER_UNREACHABLE =
  "We couldn't reach the server. Please check your connection and try again."

export function SignupForm({ onSignedUp }: SignupFormProps) {
  const [submitError, setSubmitError] = useState<string | null>(null)

  const form = useForm({
    defaultValues: { name: '', email: '', password: '' },
    validators: { onSubmit: signupSchema },
    // See login-form: a click during in-flight blur validation must still
    // submit instead of hitting TanStack's silent `canSubmit` gate.
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value }) => {
      setSubmitError(null)
      try {
        const { error } = await authClient.signUp.email({
          name: value.name,
          email: value.email,
          password: value.password,
          // The verification email's link then lands on our page, which shows
          // the verified confirmation or the friendly failure (AC1.3).
          callbackURL: '/verify-email',
        })
        if (error) {
          setSubmitError(
            error.code === 'EMAIL_PASSWORD_SIGN_UP_DISABLED'
              ? 'Sign-ups are closed right now — please come back later.'
              : error.status === 429
                ? 'Too many attempts — please wait a few minutes and try again.'
                : "We couldn't create your account. Please check your details and try again.",
          )
          return
        }
        rememberPendingVerificationEmail(value.email)
        onSignedUp()
      } catch {
        // A thrown fetch (network drop, non-JSON response) must not fail
        // silently — say something instead of leaving the button dead.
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

      <form.Field name="name" validators={{ onBlur: nameSchema }}>
        {(field) => (
          <TextField
            id="signup-name"
            label="Name"
            autoComplete="name"
            icon={User}
            value={field.state.value}
            onValueChange={(value) => field.setValue(value)}
            onBlur={field.handleBlur}
            error={firstErrorMessage(field.state.meta.errors)}
          />
        )}
      </form.Field>

      <form.Field name="email" validators={{ onBlur: emailSchema }}>
        {(field) => (
          <TextField
            id="signup-email"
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

      <form.Field name="password" validators={{ onBlur: passwordSchema }}>
        {(field) => (
          <TextField
            id="signup-password"
            label="Password"
            type="password"
            autoComplete="new-password"
            icon={Lock}
            hint="At least 8 characters."
            value={field.state.value}
            onValueChange={(value) => field.setValue(value)}
            onBlur={field.handleBlur}
            error={firstErrorMessage(field.state.meta.errors)}
          />
        )}
      </form.Field>

      <button
        type="submit"
        className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
        disabled={form.state.isSubmitting}
      >
        {form.state.isSubmitting && (
          <span className="loading loading-spinner" aria-hidden="true" />
        )}
        Create account
      </button>
    </form>
  )
}
