import { useSyncExternalStore } from 'react'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'

import { authClient } from '../../features/auth/client/auth-client'
import { consentContextOptions } from '../../features/mcp/client/consent-query'
import {
  ConsentDecision,
  ConsentErrorState,
} from '../../features/mcp/components/consent-page'

/**
 * The OAuth consent page (plan step 2, FE-1). ChatGPT reaches it after the
 * authorize endpoint redirects — unauthenticated users go to /login first
 * (authorize step 1), so the _authed layout guarantees a session here.
 * Trust lives server-side: loadConsentContext verifies the signed query
 * against the provider secret and loads the client; only a verified
 * request ever reaches the decision card. The Better Auth client plugin
 * attaches the signed `oauth_query` to the consent call automatically.
 */
export const Route = createFileRoute('/_authed/consent')({
  component: ConsentRoute,
})

function ConsentRoute() {
  const { data: session } = authClient.useSession()
  const { history } = useRouter()
  // The provider signs URL parameter values. Router search parsing interprets
  // JSON literals and can change values such as an OAuth state of "1e3".
  const readQuery = () => history.location.search
  const queryString = useSyncExternalStore(
    history.subscribe,
    readQuery,
    readQuery,
  )
  const consent = useQuery(consentContextOptions(queryString))
  if (!session) return null // The protected parent handles session loading.

  return (
    <div className="py-6">
      {consent.isPending ? (
        <div
          className="flex justify-center py-16"
          aria-busy="true"
          aria-live="polite"
        >
          <span
            className="loading loading-spinner loading-lg text-primary"
            aria-hidden="true"
          />
          <span className="sr-only">Checking the connection request…</span>
        </div>
      ) : consent.data?.status === 'ok' ? (
        <ConsentDecision
          request={consent.data.request}
          account={{ name: session.user.name, email: session.user.email }}
          onAllow={() => authClient.oauth2.consent({ accept: true })}
          onDeny={() => authClient.oauth2.consent({ accept: false })}
        />
      ) : (
        // A tampered or expired signed query, an unknown client or a fetch
        // failure all land here: an error card, never a consent form.
        <ConsentErrorState />
      )}
    </div>
  )
}
