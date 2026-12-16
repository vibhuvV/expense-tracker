import { queryOptions } from '@tanstack/react-query'

import {
  getMcpIntegrationStatus,
  loadConsentContext,
} from '../server/functions-consent-only'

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

/**
 * The router hands the validated search as an object (repeated parameters
 * as arrays). The signature check needs the original query string, so this
 * rebuilds it — URLSearchParams re-encodes exactly the way the provider
 * canonicalizes, and order does not matter to the signature.
 */
export function serializeSearch(
  search: Record<string, string | string[]>,
): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(search)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      params.append(key, item)
    }
  }
  return params.toString()
}
