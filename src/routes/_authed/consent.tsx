import { useMemo } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { authClient } from '../../features/auth/client/auth-client'
import {
  consentContextOptions,
  serializeSearch,
} from '../../features/mcp/client/consent-query'
import {
  ConsentDecision,
  ConsentErrorState,
} from '../../features/mcp/components/consent-page'

/**
 * The consent page's query must arrive COMPLETE: the provider signs every
 * authorize parameter (`ba_param` names the covered ones, `sig` carries the
 * signature), so the schema keeps all string params — repeated ones as
 * arrays — and passes them through untouched.
 */
const consentSearchSchema = z.record(
  z.string(),
  z.union([z.string(), z.array(z.string())]),
)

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
  validateSearch: zodValidator(consentSearchSchema),
  component: ConsentRoute,
})

function ConsentRoute() {
  const { data: session } = authClient.useSession()
  const search = Route.useSearch()
  const queryString = useMemo(() => serializeSearch(search), [search])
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
