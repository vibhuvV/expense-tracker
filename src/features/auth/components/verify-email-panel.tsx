/**
 * The /verify-email page's three states (AC1.3):
 *
 * - success — the email link's server-side verification redirected here
 *   without an error param (or the page verified a `?token=` itself);
 * - failure — the link was invalid or expired (`?error=<code>`), with a
 *   Resend action;
 * - verifying — only while a `?token=` in the URL is being checked via the
 *   client.
 *
 * Resend uses Better Auth's send-verification-email, which needs a session;
 * a freshly signed-up user has none, so the honest fallback is to sign in
 * with the password (the server then re-sends the link) or sign up again.
 */
import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleCheck, CircleX } from 'lucide-react'

import { authClient, readPendingVerificationEmail } from '../client/auth-client'

type PanelState = 'verifying' | 'success' | 'error'
type ResendState = 'idle' | 'sent' | 'failed'

interface VerifyEmailPanelProps {
  token?: string
  error?: string
}

export function VerifyEmailPanel({ token, error }: VerifyEmailPanelProps) {
  const [state, setState] = useState<PanelState>(() =>
    token ? 'verifying' : error ? 'error' : 'success',
  )
  const [resend, setResend] = useState<ResendState>('idle')

  useEffect(() => {
    if (!token) return
    let cancelled = false
    authClient
      .verifyEmail({ query: { token } })
      .then(({ error: verifyError }) => {
        if (!cancelled) setState(verifyError ? 'error' : 'success')
      })
      .catch(() => {
        if (!cancelled) setState('error')
      })
    return () => {
      cancelled = true
    }
  }, [token])

  if (state === 'verifying') {
    return (
      <div
        className="flex flex-col items-center gap-3 py-6"
        aria-busy="true"
        aria-live="polite"
      >
        <span
          className="loading loading-spinner loading-lg text-primary"
          aria-hidden="true"
        />
        <p className="text-sm text-base-content/70">Checking your link…</p>
      </div>
    )
  }

  if (state === 'success') {
    return (
      <div className="flex flex-col items-center gap-4 py-2 text-center">
        <CircleCheck aria-hidden="true" className="size-10 text-success" />
        <h1 className="text-xl font-semibold tracking-tight">Email verified</h1>
        <p className="text-sm text-base-content/70">
          Your address is confirmed. Sign in to get started.
        </p>
        <Link to="/login" className="btn btn-primary w-full">
          Sign in
        </Link>
      </div>
    )
  }

  const resendFailed = resend === 'failed'

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <CircleX aria-hidden="true" className="size-10 text-error" />
        <h1 className="text-xl font-semibold tracking-tight">
          This link didn't work
        </h1>
        <p className="text-sm text-base-content/70">
          That verification link is invalid or has expired — links stay valid
          for one hour.
        </p>
      </div>

      {resend === 'sent' ? (
        <div role="status" className="alert alert-success text-sm">
          <span>A fresh link is on its way — check your inbox.</span>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-primary w-full"
          onClick={() => {
            void (async () => {
              const email = readPendingVerificationEmail()
              if (!email) {
                setResend('failed')
                return
              }
              const { error: resendError } =
                await authClient.sendVerificationEmail({
                  email,
                  callbackURL: '/verify-email',
                })
              setResend(resendError ? 'failed' : 'sent')
            })()
          }}
        >
          Send a new link
        </button>
      )}

      {resendFailed && (
        <div role="status" className="alert text-sm">
          <span>
            We couldn't send a new link automatically. Sign in with your email
            and password — we'll send a fresh link — or create the account
            again.
          </span>
        </div>
      )}

      <div className="flex justify-center gap-4 text-sm">
        <Link to="/login" className="link link-primary">
          Sign in
        </Link>
        <Link to="/signup" className="link">
          Sign up again
        </Link>
      </div>
    </div>
  )
}
