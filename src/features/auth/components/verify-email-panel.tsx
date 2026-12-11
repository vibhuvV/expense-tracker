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

import { authClient, readPendingVerificationEmail } from '../client/auth-client'
import { StatusHero } from './status-hero'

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
        className="flex flex-col items-center gap-4 py-6"
        aria-busy="true"
        aria-live="polite"
      >
        <span className="auth-pop grid size-14 place-items-center rounded-full bg-primary/10 ring-4 ring-primary/25">
          <span
            className="loading loading-spinner text-primary"
            aria-hidden="true"
          />
        </span>
        <p className="text-sm text-base-content/70">Checking your link…</p>
      </div>
    )
  }

  if (state === 'success') {
    return (
      <StatusHero
        tone="success"
        title="Email verified"
        action={
          <Link
            to="/login"
            className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
          >
            Sign in
          </Link>
        }
      >
        Your address is confirmed. Sign in to get started.
      </StatusHero>
    )
  }

  const resendFailed = resend === 'failed'

  return (
    <div className="flex flex-col gap-5">
      <StatusHero tone="error" title="This link didn't work">
        That verification link is invalid or has expired — links stay valid for
        one hour.
      </StatusHero>

      {resend === 'sent' ? (
        <div
          role="status"
          className="rounded-xl border border-success/25 bg-success/10 px-3.5 py-3 text-sm text-success"
        >
          A fresh link is on its way — check your inbox.
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-primary h-11 w-full rounded-lg font-semibold shadow-lg shadow-primary/25"
          onClick={() => {
            void (async () => {
              const email = readPendingVerificationEmail()
              if (!email) {
                setResend('failed')
                return
              }
              try {
                const { error: resendError } =
                  await authClient.sendVerificationEmail({
                    email,
                    callbackURL: '/verify-email',
                  })
                setResend(resendError ? 'failed' : 'sent')
              } catch {
                // Thrown fetch (network drop): the failure notice below is
                // already the honest fallback for "we couldn't send".
                setResend('failed')
              }
            })()
          }}
        >
          Send a new link
        </button>
      )}

      {resendFailed && (
        <div
          role="status"
          className="rounded-xl border border-base-300 bg-base-200/60 px-3.5 py-3 text-sm text-base-content/80"
        >
          We couldn't send a new link automatically. Sign in with your email and
          password — we'll send a fresh link — or create the account again.
        </div>
      )}

      <div className="flex justify-center gap-4 border-t border-base-300/60 pt-4 text-sm">
        <Link to="/login" className="link link-primary font-medium">
          Sign in
        </Link>
        <Link to="/signup" className="link link-hover">
          Sign up again
        </Link>
      </div>
    </div>
  )
}
