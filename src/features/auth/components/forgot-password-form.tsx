/**
 * "Forgot password" (AC1.6): whatever the server answers — including nothing
 * at all — the SAME generic success message is shown, so the form never
 * reveals whether an account exists. Even a network error gets the same
 * screen: the user can retry and learn nothing about other people's
 * accounts.
 */
import { useForm } from '@tanstack/react-form'

import { authClient } from '../client/auth-client'
import { emailSchema, forgotPasswordSchema } from '../client/auth-schema'
import { firstErrorMessage } from './form-utils'
import { TextField } from './text-field'

interface ForgotPasswordFormProps {
  onRequested: () => void
}

export function ForgotPasswordForm({ onRequested }: ForgotPasswordFormProps) {
  const form = useForm({
    defaultValues: { email: '' },
    validators: { onSubmit: forgotPasswordSchema },
    onSubmit: async ({ value }) => {
      // The response is intentionally ignored — known and unknown addresses
      // behave identically (AC1.6).
      await authClient.requestPasswordReset({
        email: value.email,
        redirectTo: '/reset-password',
      })
      onRequested()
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
      <form.Field name="email" validators={{ onBlur: emailSchema }}>
        {(field) => (
          <TextField
            id="forgot-email"
            label="Email"
            type="email"
            autoComplete="email"
            value={field.state.value}
            onValueChange={(value) => field.setValue(value)}
            onBlur={field.handleBlur}
            error={firstErrorMessage(field.state.meta.errors)}
          />
        )}
      </form.Field>

      <button
        type="submit"
        className="btn btn-primary w-full"
        disabled={!form.state.canSubmit || form.state.isSubmitting}
      >
        {form.state.isSubmitting && (
          <span className="loading loading-spinner" aria-hidden="true" />
        )}
        Send reset link
      </button>
    </form>
  )
}
