/**
 * MCP server functions (Architecture §3/§7 — the feature's only
 * createServerFn module). Two session-protected POST functions:
 *
 * `loadConsentContext` is the server-side trust boundary of /consent
 * (plan step 2): it verifies the signed OAuth query with the provider's
 * secret (the signature covers every authorize parameter and expires with
 * the code), then loads the requesting client. The page NEVER renders a
 * consent form when verification fails, and the result only carries
 * metadata the page actually displays — never client secrets or the
 * redirect_uris list.
 *
 * The function fails CLOSED: any unexpected error (unknown or disabled
 * client, network, …) resolves to `{ status: 'invalid' }` instead of
 * throwing, because a consent page that errors must not degrade into a
 * form. The session boundary is still `sessionMiddleware`; this handler
 * only adds the OAuth-specific checks on top.
 *
 * `getMcpIntegrationStatus` is the Settings → Integrations panel's server
 * side — whether writes are enabled, the endpoint URL to copy into the
 * client, the user's time zone and the user's ACTIVE MCP consent grants
 * (filtered to clients linked to the MCP resource — a plain OAuth consent
 * for some other client never surfaces as an integration).
 *
 * `disconnectMcpClient` is the Disconnect action (security review, plan
 * step 2): it revokes the grant AND the tokens. The consent row is loaded
 * through a SCOPED query (a foreign or unknown consentId is a 404 and
 * nothing is touched); the clientId naming the token families to delete
 * comes from that verified row, never from client input; and the consent
 * row, the client's refresh tokens and its access tokens are deleted in
 * ONE transaction.
 *
 * `consentContextFor` is the extracted, framework-free trust boundary of
 * /consent: signature verification fails CLOSED, and so does an unknown or
 * disabled client. It is exported for server tests, which drive it with a
 * genuinely signed authorize query and the provider's own secret.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

import { sessionMiddleware, runProtected } from '../../../server/server-fn'
import {
  disconnectMcpInput,
  integrationStatusDto,
  type DisconnectResult,
  type IntegrationStatus,
} from '../schema'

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
    // Server-only modules, dynamically imported so none of the OAuth
    // provider graph reaches the client bundle (see server-fn.ts).
    const [{ auth }, { getRequest }] = await Promise.all([
      import('../../../server/auth'),
      import('@tanstack/react-start/server'),
    ])
    const { secret } = await auth.$context
    // The trust boundary itself (signature verification + fail-closed
    // client lookup) lives in consentContextFor, shared with tests.
    return consentContextFor(data.query, secret, async (clientId) => {
      const client = await auth.api.getOAuthClientPublic({
        query: { client_id: clientId },
        headers: getRequest().headers,
      })
      return {
        client_name: client.client_name ?? null,
        client_uri: client.client_uri ?? null,
        tos_uri: client.tos_uri ?? null,
        policy_uri: client.policy_uri ?? null,
      }
    })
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
        { findClientNames, mcpLinkedClientIds },
      ] = await Promise.all([
        import('../../../server/auth'),
        import('@tanstack/react-start/server'),
        import('../../../lib/env'),
        // Architecture §3: functions files never import a repo — the
        // client-name lookup and the MCP-link filter go through the
        // feature's service.
        import('./service'),
      ])

      // The provider's session-protected consent list. Filtered to MCP
      // clients (clients linked to the MCP resource): a plain OAuth
      // consent for some other client is not an Expense Tracker
      // integration and must not show in this panel.
      const rows = await auth.api.getOAuthConsents({
        headers: getRequest().headers,
      })
      const clientIds = rows.map((row) => String(row.clientId))
      const [names, linked] = await Promise.all([
        findClientNames(clientIds),
        mcpLinkedClientIds(clientIds, mcpResource),
      ])
      const consents: IntegrationStatus['consents'] = []
      for (const row of rows) {
        const clientId = String(row.clientId)
        if (!linked.has(clientId)) continue
        const { createdAt } = row
        consents.push({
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
        })
      }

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

export const disconnectMcpClient = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(disconnectMcpInput)
  .handler(({ data, context }) =>
    runProtected(context.requestId, async (): Promise<DisconnectResult> => {
      // The service owns the ownership checks: the consentId must be the
      // session user's own row, and the client to revoke is read from it.
      const { disconnectMcpClient: disconnectMcpClientService } =
        await import('./service')
      return disconnectMcpClientService(context.scope, data)
    }),
  )

/* --------------------------------------------------------------------- *
 * The /consent trust boundary — shared with tests/server/mcp.consent.test.ts
 * --------------------------------------------------------------------- */

/** The client fields the consent page renders (display-only claims). */
export interface ConsentClient {
  client_name: string | null
  client_uri: string | null
  tos_uri: string | null
  policy_uri: string | null
}

/**
 * The framework-free core of loadConsentContext: rebuild the signed subset
 * (the page's own params stay out, `ba_param` names the covered parameter
 * names, `sig` carries the signature), verify it with the provider's
 * secret, then shape the display fields. FAILS CLOSED everywhere — a
 * missing signature, stripped ba_param, bad/expired signature or an
 * unknown/failed client lookup all resolve to `{ status: 'invalid' }`.
 * Exported for tests/server/mcp.consent.test.ts, which drives it with a
 * genuinely signed query.
 */
export async function consentContextFor(
  query: string,
  secret: string,
  lookupClient: (clientId: string) => Promise<ConsentClient>,
): Promise<ConsentContext> {
  try {
    const { verifyOAuthQueryParams } =
      await import('@better-auth/oauth-provider')

    const params = new URLSearchParams(query)
    if (!params.has('sig')) return { status: 'invalid' }
    const signedNames = params.getAll('ba_param')
    if (signedNames.length === 0) return { status: 'invalid' }
    const signed = new URLSearchParams()
    for (const [key, value] of params.entries()) {
      if (key === 'sig' || key === 'ba_param' || signedNames.includes(key)) {
        signed.append(key, value)
      }
    }
    if (!(await verifyOAuthQueryParams(signed.toString(), secret))) {
      return { status: 'invalid' }
    }

    const clientId = params.get('client_id')
    const redirectUri = params.get('redirect_uri')
    if (!clientId || !redirectUri) return { status: 'invalid' }
    // Any lookup failure (unknown or disabled client) fails closed to the
    // same `invalid` state — never a consent form.
    const client = await lookupClient(clientId)
    const scopes = (params.get('scope') ?? '').split(/\s+/).filter(Boolean)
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
    return { status: 'invalid' }
  }
}

/** The host of an https URL, or null when it is not one. */
function safeHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.host : null
  } catch {
    return null
  }
}
