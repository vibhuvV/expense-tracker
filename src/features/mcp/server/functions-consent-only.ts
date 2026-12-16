/**
 * CONSENT-ONLY server functions for the MCP consent page (plan step 2, FE-1).
 * NOTE FOR THE ORCHESTRATOR: this file is deliberately suffixed
 * `-CONSENT-ONLY` — reconcile it with the backend slice's
 * src/features/mcp/server/functions.ts rather than duplicating.
 *
 * `loadConsentContext` is the server-side trust boundary of /consent:
 * it verifies the signed OAuth query with the provider's secret (the
 * signature covers every authorize parameter and expires with the code),
 * then loads the requesting client. The page NEVER renders a consent form
 * when verification fails, and the result only carries metadata the page
 * actually displays — never client secrets or the redirect_uris list.
 *
 * The function fails CLOSED: any unexpected error (unknown or disabled
 * client, network, …) resolves to `{ status: 'invalid' }` instead of
 * throwing, because a consent page that errors must not degrade into a
 * form. The session boundary is still `sessionMiddleware`; this handler
 * only adds the OAuth-specific checks on top.
 *
 * `getMcpIntegrationStatus` (BE-2, plan step 2) is appended here while the
 * canonical functions.ts fold is deferred: it is the Settings →
 * Integrations panel's server side — whether writes are enabled, the
 * endpoint URL to copy into the client, the user's time zone and the
 * user's ACTIVE consent grants (the rows the Disconnect action deletes;
 * deleting one immediately cuts off that client's outstanding access
 * tokens at the /mcp gate).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { sessionMiddleware, runProtected } from '../../../server/server-fn'
import { integrationStatusDto, type IntegrationStatus } from '../schema'

/** What the consent page renders, in display-ready shapes. */
export interface ConsentRequest {
  clientId: string
  clientName: string | null
  clientUri: string | null
  tosUri: string | null
  policyUri: string | null
  /** True when client_id is an https URL (a CIMD client) — the page shows its host. */
  clientIdIsHttpsUrl: boolean
  /** The signed redirect_uri exactly as the client sent it. */
  redirectUri: string
  scopes: string[]
}

export type ConsentContext =
  { status: 'invalid' } | { status: 'ok'; request: ConsentRequest }

const consentQueryInput = z.object({
  /** The consent page's full query string, passed through untouched. */
  query: z.string().min(1).max(8192),
})

export const loadConsentContext = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(consentQueryInput)
  .handler(async ({ data }): Promise<ConsentContext> => {
    try {
      // Server-only modules, dynamically imported so none of the OAuth
      // provider graph reaches the client bundle (see server-fn.ts).
      const [{ auth }, { getRequest }, { verifyOAuthQueryParams }] =
        await Promise.all([
          import('../../../server/auth'),
          import('@tanstack/react-start/server'),
          import('@better-auth/oauth-provider'),
        ])

      // Rebuild the signed subset exactly as the provider does when it
      // signs: the page's own params stay out, `ba_param` names which
      // parameter names are covered, `sig` carries the signature.
      const params = new URLSearchParams(data.query)
      if (!params.has('sig')) return { status: 'invalid' }
      const signedNames = params.getAll('ba_param')
      if (signedNames.length === 0) return { status: 'invalid' }
      const signed = new URLSearchParams()
      for (const [key, value] of params.entries()) {
        if (key === 'sig' || key === 'ba_param' || signedNames.includes(key)) {
          signed.append(key, value)
        }
      }

      const { secret } = await auth.$context
      if (!(await verifyOAuthQueryParams(signed.toString(), secret))) {
        return { status: 'invalid' }
      }

      const clientId = params.get('client_id')
      const redirectUri = params.get('redirect_uri')
      if (!clientId || !redirectUri) return { status: 'invalid' }
      const scopes = (params.get('scope') ?? '').split(/\s+/).filter(Boolean)

      // Session required (401 otherwise), 404 for unknown/disabled clients —
      // both fail closed to the same `invalid` state.
      const client = await auth.api.getOAuthClientPublic({
        query: { client_id: clientId },
        headers: getRequest().headers,
      })

      return {
        status: 'ok',
        request: {
          clientId,
          clientName: client.client_name ?? null,
          clientUri: client.client_uri ?? null,
          tosUri: client.tos_uri ?? null,
          policyUri: client.policy_uri ?? null,
          clientIdIsHttpsUrl: safeHttpsUrl(clientId) !== null,
          redirectUri,
          scopes,
        },
      }
    } catch {
      // Fail closed: tampered, expired, unknown client or an unexpected
      // failure all render the same error state — never a consent form.
      return { status: 'invalid' }
    }
  })

export const getMcpIntegrationStatus = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, async (): Promise<IntegrationStatus> => {
      // Server-only modules stay dynamic so the client bundle never sees
      // them (the sessionMiddleware client-safe split, see server-fn.ts).
      const [
        { auth, mcpResource },
        { getRequest },
        { env },
        { findClientNames },
      ] = await Promise.all([
        import('../../../server/auth'),
        import('@tanstack/react-start/server'),
        import('../../../lib/env'),
        import('./repo'),
      ])

      // The provider's session-protected consent list — the rows the
      // Disconnect action deletes (the /mcp gate refuses a client whose
      // row is gone, so this list IS the live connection status).
      const rows = await auth.api.getOAuthConsents({
        headers: getRequest().headers,
      })
      const names = await findClientNames(
        rows.map((row) => String(row.clientId)),
      )
      const consents: IntegrationStatus['consents'] = rows.map((row) => {
        const clientId = String(row.clientId)
        const { createdAt } = row
        return {
          id: String(row.id),
          clientId,
          clientName: names.get(clientId) ?? null,
          scopes: Array.isArray(row.scopes)
            ? row.scopes.map((scope) => String(scope))
            : [],
          createdAt:
            createdAt instanceof Date
              ? createdAt.toISOString()
              : new Date(String(createdAt)).toISOString(),
        }
      })

      // The output contract is the boundary: safe shapes only, validated
      // before the panel ever sees it.
      return integrationStatusDto.parse({
        writesEnabled: env.mcpWritesEnabled,
        endpointUrl: mcpResource,
        timeZone: context.timeZone,
        consents,
      })
    }),
  )

/** The host of an https URL, or null when it is not one. */
function safeHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.host : null
  } catch {
    return null
  }
}
