/**
 * "Set a new password" (AC1.6). The one-time token arrives in the URL after
 * the email link was validated by the Better Auth endpoint; a failure there
 * redirects with `?error=INVALID_TOKEN` and the page shows the friendly
 * expired-link state instead of the form. Submitting a good token revokes
 * every existing session (server-side), which is why the login screen gets
 * the success notice afterwards.
 */
import { useState } from 'react'
import { useForm } from '@tanstack/react-form'

import { authClient } from '../client/auth-client'
import { passwordSchema, resetPasswordFormSchema } from '../client/auth-schema'
import { firstErrorMessage } from './form-utils'
import { TextField } from './text-field'

interface ResetPasswordFormProps {
  token: string
  onReset: () => void
}

export function ResetPasswordForm({ token, onReset }: ResetPasswordFormProps) {
  const [submitError, setSubmitError] = useState<string | null>(null)

  const form = useForm({
    defaultValues: { password: '' },
    validators: { onSubmit: resetPasswordFormSchema },
    onSubmit: async ({ value }) => {
      setSubmitError(null)
      const { error } = await authClient.resetPassword({
        newPassword: value.password,
        token,
      })
      if (error) {
        // The token is single-use and valid for one hour; by the time the
        // POST fails, asking for a fresh link is the only way forward.
        setSubmitError(
          'This reset link is invalid or has expired. Please request a new one.',
        )
        return
      }
      onReset()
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
        <div role="alert" className="alert alert-error text-sm">
          <span>{submitError}</span>
        </div>
      )}

      <form.Field name="password" validators={{ onBlur: passwordSchema }}>
        {(field) => (
          <TextField
            id="reset-password"
            label="New password"
            type="password"
            autoComplete="new-password"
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
        className="btn btn-primary w-full"
        disabled={!form.state.canSubmit || form.state.isSubmitting}
      >
        {form.state.isSubmitting && (
          <span className="loading loading-spinner" aria-hidden="true" />
        )}
        Set new password
      </button>
    </form>
  )
}
