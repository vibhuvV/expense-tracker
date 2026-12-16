import { queryOptions } from '@tanstack/react-query'

import {
  getMcpIntegrationStatus,
  loadConsentContext,
} from '../server/functions'

/**
 * MCP feature query keys (one place, per Architecture §7). The consent
 * verdict is keyed by the EXACT signed query string, so a different
 * authorization request can never reuse another request's verification.
 */
export const mcpKeys = {
  consent: (queryString: string) => ['mcp', 'consent', queryString] as const,
  /** Settings → Integrations status: the writes master switch + live consents. */
  integrationStatus: ['mcp', 'integration-status'] as const,
}

export function integrationStatusOptions() {
  return queryOptions({
    queryKey: mcpKeys.integrationStatus,
    queryFn: () => getMcpIntegrationStatus(),
    // Connection state must render fresh: Disconnect elsewhere (or in
    // ChatGPT itself) changes which consent rows exist.
    staleTime: 0,
  })
}

export function consentContextOptions(queryString: string) {
  return queryOptions({
    queryKey: mcpKeys.consent(queryString),
    queryFn: () => loadConsentContext({ data: { query: queryString } }),
    // A signed query expires with the authorization code (~10 minutes);
    // the verdict is for this page visit only.
    gcTime: 0,
    staleTime: 0,
    retry: false,
  })
}
