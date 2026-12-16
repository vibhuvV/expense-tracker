import { useId, useState } from 'react'

import type { ConsentRequest } from '../server/functions-consent-only'

import { CATEGORY_MATCHING_NOTE, CREATE_SCOPE, scopeCopy } from './scope-copy'

export type { ConsentRequest }

/**
 * Display text for the signed redirect_uri (docs' security guidance): the
 * HOST for web callbacks, the whole URI for private-use native schemes
 * (com.example.app:/callback has no host). Never throws.
 */
export function redirectDisplay(redirectUri: string): string {
  try {
    const url = new URL(redirectUri)
    if (url.host) return url.host
    return redirectUri
  } catch {
    return redirectUri
  }
}

/** The client_id host when it is an https URL (CIMD clients), else null. */
export function clientIdHost(clientId: string): string | null {
  try {
    const url = new URL(clientId)
    return url.protocol === 'https:' && url.host ? url.host : null
  } catch {
    return null
  }
}

/** A client-supplied URL is linked only when it is https; otherwise plain text. */
export function httpsHref(value: string | null): string | null {
  if (!value) return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

interface ConsentDecisionProps {
  /** Verified server-side; the page never renders without it. */
  request: ConsentRequest
  /** The signed-in account that would grant access. */
  account: { name: string; email: string }
  /** authClient.oauth2.consent({ accept: true }) — wired by the route. */
  onAllow: () => Promise<{ error?: unknown } | void>
  /** authClient.oauth2.consent({ accept: false }) — wired by the route. */
  onDeny: () => Promise<{ error?: unknown } | void>
}

/**
 * The Allow/Deny decision card for /consent (plan step 2). Presentational:
 * the route wires the session account and the Better Auth consent endpoint,
 * whose client plugin attaches the signed `oauth_query` automatically.
 *
 * Security posture (Better Auth docs): client-supplied name and links are
 * presented AS CLAIMS ("says it is"), never as a verified mark; logo_uri is
 * never rendered as an <img>; non-https links render as plain text; the
 * redirect target and, for CIMD clients, the client_id host are shown so
 * the user can check where the response goes.
 */
export function ConsentDecision({
  request,
  account,
  onAllow,
  onDeny,
}: ConsentDecisionProps) {
  const id = useId()
  const [pending, setPending] = useState<'allow' | 'deny' | null>(null)
  const [denied, setDenied] = useState(false)
  const [error, setError] = useState<string>()

  const decide = async (accept: boolean) => {
    setError(undefined)
    setPending(accept ? 'allow' : 'deny')
    try {
      const result = await (accept ? onAllow() : onDeny())
      if (result && result.error) {
        setError('Could not record your choice. Try again.')
        return
      }
      // On success the plugin navigates the browser; if navigation lingers
      // (or the redirect failed validation), say plainly what happened.
      if (!accept) setDenied(true)
    } catch {
      setError('Could not record your choice. Try again.')
    } finally {
      setPending(null)
    }
  }

  const websiteHref = httpsHref(request.clientUri)
  const tosHref = httpsHref(request.tosUri)
  const policyHref = httpsHref(request.policyUri)
  const idHost = clientIdHost(request.clientId)
  const hasLinks = websiteHref || tosHref || policyHref

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="mx-auto w-full max-w-xl space-y-4 rounded-box border border-base-300 bg-base-100 p-4 sm:p-6"
    >
      <h1 id={`${id}-heading`} className="text-xl font-semibold">
        Allow access to your account?
      </h1>
      <p className="text-sm text-base-content/70">
        An application is asking to connect to your Expense Tracker account.
        Check what it asks for before you decide.
      </p>

      {error && (
        <div role="alert" className="alert alert-error text-sm">
          {error}
        </div>
      )}
      {denied && (
        <div role="status" className="alert text-sm">
          Access denied — nothing was shared.
        </div>
      )}

      <dl className="space-y-2.5 text-sm">
        <div>
          <dt className="text-base-content/60">The application says it is</dt>
          <dd>
            {request.clientName ?? 'Name not provided'}
            {request.clientUri ? (
              <>
                {' '}
                {websiteHref ? (
                  <a
                    href={websiteHref}
                    rel="noreferrer noopener"
                    target="_blank"
                    className="link link-hover break-all"
                  >
                    ({request.clientUri})
                  </a>
                ) : (
                  <span className="text-base-content/70 break-all">
                    ({request.clientUri})
                  </span>
                )}
              </>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="text-base-content/60">
            After you choose, the response goes to
          </dt>
          <dd className="break-all">{redirectDisplay(request.redirectUri)}</dd>
        </div>
        {idHost && (
          <div>
            <dt className="text-base-content/60">Client ID host</dt>
            <dd className="break-all">{idHost}</dd>
          </div>
        )}
      </dl>
      <p className="text-xs text-base-content/60">
        This application is not verified by Expense Tracker — the name and links
        above are exactly what the application supplied about itself
        {hasLinks ? ' (only https links are clickable)' : ''}.
      </p>

      <div>
        <h2 className="text-sm font-semibold">It asks to</h2>
        <ul className="mt-2 space-y-2">
          {request.scopes.map((scope) => {
            const copy = scopeCopy(scope)
            return (
              <li
                key={scope}
                className="rounded-field border border-base-300 p-3"
              >
                <p className="text-sm font-medium">{copy?.title ?? scope}</p>
                <p className="text-sm text-base-content/70">
                  {copy?.description ?? `Requested access: ${scope}`}
                </p>
                {scope === CREATE_SCOPE && (
                  <p className="mt-1 text-xs text-base-content/60">
                    {CATEGORY_MATCHING_NOTE}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      </div>

      <p className="text-sm text-base-content/70">
        You are signed in as{' '}
        <strong>
          {account.email}
          {account.name ? ` (${account.name})` : ''}
        </strong>
        .
      </p>

      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <button
          type="button"
          className="btn btn-outline btn-error"
          disabled={pending !== null}
          onClick={() => void decide(false)}
        >
          Deny
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={pending !== null}
          onClick={() => void decide(true)}
        >
          {pending === 'allow' && (
            <span
              className="loading loading-spinner size-4"
              aria-hidden="true"
            />
          )}
          Allow
        </button>
      </div>
    </section>
  )
}

/**
 * The error card shown for a tampered, expired or unverifiable signed query
 * (and for unknown/disabled clients) — never a consent form.
 */
export function ConsentErrorState() {
  const id = useId()
  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="mx-auto w-full max-w-xl space-y-3 rounded-box border border-error/30 bg-error/5 p-4 sm:p-6"
    >
      <h1 id={`${id}-heading`} className="text-xl font-semibold">
        This connection request is not valid
      </h1>
      <p className="text-sm text-base-content/70">
        The sign-in link has expired, was already used, or was changed on the
        way. Nothing has been shared — start again from ChatGPT.
      </p>
    </section>
  )
}
