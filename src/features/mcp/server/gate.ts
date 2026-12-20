/**
 * Route-boundary helpers for /mcp (plan step 2, finished by BE-2): the
 * grant-revocation check and the per-user rate limit. THE ROUTE is the only
 * caller — these run before any JSON-RPC dispatch, covering reads and
 * writes alike. Framework-free; the route owns the HTTP shapes (challenges,
 * status codes).
 */
import type { Scope } from '../../../db/owned'
import * as repo from './repo'

const NO_STORE = 'no-store'

/**
 * tools/call rate limit: 30 calls per rolling-fixed hour per user, shared
 * across instances through mcp_rate_limits (single upsert). Discovery
 * (initialize / tools/list / ping) is exempt — the counter exists to bound
 * account-data access and write attempts, not handshakes.
 */
export const MCP_TOOL_CALLS_PER_HOUR = 30
export const MCP_TOOL_CALL_WINDOW_SECONDS = 3600

/**
 * True when (user, client) still has an ACTIVE consent row — i.e. the user
 * has not disconnected this integration. A missing/false answer must make
 * the route answer 401 invalid_token so the client starts a fresh
 * authorization (the RFC 9728 challenge), never a silent data path.
 */
export async function isGrantActive(
  scope: Scope,
  clientId: string,
): Promise<boolean> {
  if (scope.userId === '' || clientId === '') return false
  return (await readGrantScopes(scope, clientId)) !== undefined
}

export function readGrantScopes(
  scope: Scope,
  clientId: string,
  resource?: string,
) {
  if (scope.userId === '' || clientId === '') return Promise.resolve(undefined)
  return repo.findGrantScopes(scope, clientId, resource)
}

export interface RateLimitDecision {
  allowed: boolean
  /** Seconds until the current window closes (Retry-After when refused). */
  retryAfterSeconds: number
}

/**
 * Returns the RFC 6750 insufficient_scope challenge as a READY Response, or
 * null when every required scope is granted (nothing to enforce).
 *
 * WHY A RESPONSE INSTEAD OF THE PLUGIN'S createInsufficientScopeError THROW:
 * the plugin converts a thrown insufficient-scope error only when the error
 * instance is in ITS module's WeakSet registry — and the production build
 * splits `better-auth/oauth2` into two server chunks (the route's dynamic
 * import vs @better-auth/mcp's static graph), so the registries differ and
 * the thrown error escapes as an unhandled 500. The tests pin this exact
 * envelope; building it here keeps the guarantee independent of chunking.
 */
export function insufficientScopeChallenge(
  required: readonly string[],
  resource: string,
  caller?: { clientId: string; id: unknown },
): Response | null {
  // Sorted so the challenge (and its scope list) is canonical.
  const scopes = [...new Set(required)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  if (scopes.length === 0) return null
  const missing = scopes.join(' ')
  const metadataUrl = new URL(
    '/.well-known/oauth-protected-resource/mcp',
    resource,
  ).toString()
  const message = `This tool needs the ${missing} scope. Request it from your client's connection settings and retry.`
  const challenge = `Bearer error="insufficient_scope", error_description="${message}", scope="${missing}", resource_metadata="${metadataUrl}"`
  // ChatGPT requires a failed tool result for interactive reauthorization.
  // Only the response encoding varies. Both paths deny access before dispatch.
  if (
    caller?.clientId.startsWith('https://chatgpt.com/') &&
    (typeof caller.id === 'string' || typeof caller.id === 'number')
  ) {
    return Response.json(
      {
        jsonrpc: '2.0',
        id: caller.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: message }],
          _meta: { 'mcp/www_authenticate': [challenge] },
        },
      },
      { headers: { 'cache-control': NO_STORE } },
    )
  }
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      error: { code: -32000, message },
      id: null,
    }),
    {
      status: 403,
      headers: {
        'cache-control': NO_STORE,
        'www-authenticate': challenge,
      },
    },
  )
}

/**
 * Consumes one tools/call slot for the user. The window is a fixed hour
 * bucket that starts at the first call after the previous window closed;
 * the verdict names how long a refused caller must wait.
 */
export async function consumeToolCall(
  scope: Scope,
  now: Date,
): Promise<RateLimitDecision> {
  const windowStart = new Date(
    now.getTime() - MCP_TOOL_CALL_WINDOW_SECONDS * 1000,
  )
  const verdict = await repo.bumpToolCallUsage(scope, now, windowStart)
  const windowEndsAt =
    verdict.windowStartedAt.getTime() + MCP_TOOL_CALL_WINDOW_SECONDS * 1000
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((windowEndsAt - now.getTime()) / 1000),
  )
  return {
    allowed: verdict.count <= MCP_TOOL_CALLS_PER_HOUR,
    retryAfterSeconds,
  }
}
