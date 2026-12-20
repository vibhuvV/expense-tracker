/**
 * POST /mcp — the stateless MCP Streamable HTTP endpoint (Phase 10,
 * docs/MCP_IMPLEMENTATION_PLAN.md steps 1–3). THE security boundary here is
 * the OAuth gate: every request must carry a bearer access token issued for
 * this MCP resource (audience-bound, signature/issuer/expiry verified by
 * requireMcpAuth); cookie-only requests are never authenticated (the
 * session cookie plays no part on this route).
 *
 * Order of the gate, all before any JSON-RPC dispatch:
 *  1. requireMcpAuth verifies the token (401 RFC 9728 challenge when
 *     missing/invalid). Discovery (initialize / tools/list / ping) is open
 *     to ANY valid token — it exposes no account data — so there is no
 *     blanket requiredScopes any more.
 *  2. Grant check: an ACTIVE oauth consent row must still exist for
 *     (subject, azp). A disconnected (revoked) grant answers 401
 *     invalid_token so the client re-authorizes — outstanding access tokens
 *     die the moment Disconnect deletes the row (reads AND writes alike).
 *  3. Rate limit on tools/call (discovery exempt): per-user, DB-backed so
 *     every instance shares it; over the limit answers 429 + Retry-After.
 *  4. Per-tool scope check on tools/call: the tool's required scope must be
 *     in the verified token's scope claim, otherwise the RFC 6750
 *     insufficient_scope challenge is raised for step-up (a tool error
 *     for ChatGPT, HTTP 403 otherwise). add_transaction needs transactions:create; the
 *     read tools need transactions:read — neither satisfies the other.
 *
 * - GET/DELETE -> 405 (Streamable HTTP: no SSE sessions are served; only
 *   the 2026-07-28 stateless JSON protocol, see features/mcp/server/tool.ts).
 *
 * All server-only imports stay DYNAMIC inside the handler (the cron-route
 * pattern) so nothing server-only can leak into a client graph. Every
 * response carries Cache-Control: no-store.
 */
import { createFileRoute } from '@tanstack/react-router'

const NO_STORE = 'no-store'

/** 405 for the methods the stateless endpoint never serves. */
function methodNotAllowed(): Response {
  return new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: { 'cache-control': NO_STORE, allow: 'POST' },
  })
}

/** The JSON-RPC error envelope the SDK's own challenges use (id null). */
function jsonRpcChallenge(
  status: number,
  message: string,
  authenticate: string,
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      error: { code: -32000, message },
      id: null,
    }),
    {
      status,
      headers: {
        'cache-control': NO_STORE,
        'www-authenticate': authenticate,
      },
    },
  )
}

/**
 * 401 invalid_token for a revoked (disconnected) grant: RFC 6750/9728
 * challenge so MCP clients re-auth, exactly the shape requireMcpAuth uses
 * for unauthenticated calls.
 */
function revokedGrantResponse(resource: string): Response {
  const metadataUrl = new URL(
    '/.well-known/oauth-protected-resource/mcp',
    resource,
  ).toString()
  return jsonRpcChallenge(
    401,
    'The linked account has disconnected this integration. Please authorize again.',
    `Bearer error="invalid_token", error_description="The grant was revoked", resource_metadata="${metadataUrl}"`,
  )
}

/** 429 for an exhausted tools/call budget. */
function rateLimitedResponse(retryAfterSeconds: number): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message:
          'Too many tool calls. Please wait before calling this tool again.',
      },
      id: null,
    }),
    {
      status: 429,
      headers: {
        'cache-control': NO_STORE,
        'retry-after': String(retryAfterSeconds),
      },
    },
  )
}

/**
 * Peeks at the JSON-RPC envelope WITHOUT consuming the body (the clone is
 * what the MCP handler reads): which method, and for tools/call which tool.
 * Malformed bodies yield null — the SDK owns their error responses.
 */
async function peekRpc(
  request: Request,
): Promise<{ method: string; name?: string; id: unknown } | null> {
  try {
    const body = (await request.clone().json()) as {
      id?: unknown
      method?: unknown
      params?: { name?: unknown }
    }
    if (typeof body.method !== 'string') return null
    const name =
      typeof body.params?.name === 'string' && body.params.name !== ''
        ? body.params.name
        : undefined
    return { method: body.method, name, id: body.id }
  } catch {
    return null
  }
}

export const Route = createFileRoute('/mcp')({
  server: {
    handlers: {
      GET: () => methodNotAllowed(),
      DELETE: () => methodNotAllowed(),
      POST: async ({ request }) => {
        const { auth, mcpResource } = await import('../server/auth')
        const { requireMcpAuth } = await import('@better-auth/mcp')
        const tool = await import('../features/mcp/server/tool')
        const gate = await import('../features/mcp/server/gate')
        const mcp = tool.createMcpFetchHandler()

        const authorized = requireMcpAuth(
          auth,
          // Verified-token continuation: forward the request to the MCP
          // handler with the claims stamped as authInfo, so the tool glue
          // can resolve the user server-side (extra.sub). Never logged.
          async (req, claims) => {
            const userId = typeof claims.sub === 'string' ? claims.sub : ''
            const clientId =
              typeof claims.azp === 'string' && claims.azp !== ''
                ? claims.azp
                : typeof claims.client_id === 'string'
                  ? claims.client_id
                  : ''

            // 2. Grant check — reads and writes alike stop the moment the
            // consent row (the Disconnect target) is gone.
            const activeScopes = await gate.readGrantScopes(
              { userId },
              clientId,
              mcpResource,
            )
            if (!activeScopes) return revokedGrantResponse(mcpResource)

            const rpc = await peekRpc(req)
            const scopeClaim =
              typeof claims.scope === 'string' ? claims.scope : ''
            // An unexpired token cannot retain privileges after consent narrows.
            const current = new Set(activeScopes)
            const granted = new Set(
              scopeClaim.split(' ').filter((scope) => current.has(scope)),
            )

            if (rpc?.method === 'tools/call') {
              // 3. Rate limit (per user, before any dispatch; discovery is
              // exempt by only counting tools/call).
              const verdict = await gate.consumeToolCall({ userId }, new Date())
              if (!verdict.allowed) {
                return rateLimitedResponse(verdict.retryAfterSeconds)
              }
              // 4. Per-tool scope enforcement — the OAuth step-up
              // challenge naming the scope the client must request, built
              // directly (see gate.insufficientScopeChallenge: the plugin's
              // thrown-error translation cannot cross the build's chunks).
              const required =
                rpc.name !== undefined
                  ? (
                      tool.TOOL_REQUIRED_SCOPES as Record<
                        string,
                        readonly string[]
                      >
                    )[rpc.name]
                  : undefined
              if (
                required !== undefined &&
                !required.every((scope) => granted.has(scope))
              ) {
                const challenge = gate.insufficientScopeChallenge(
                  required.some(
                    (scope) =>
                      scope === 'cards:read' || scope === 'transactions:edit',
                  )
                    ? [...granted, ...required]
                    : [...required],
                  mcpResource,
                  { clientId, id: rpc.id },
                )
                if (challenge) return challenge
              }
            }

            return mcp.fetch(req, {
              authInfo: {
                token: '',
                clientId,
                scopes: [...granted],
                extra: { sub: claims.sub },
              },
            })
          },
          {
            // Same resource identifier the mcp() plugin issues tokens for
            // (audience binding). NO blanket requiredScopes: per-tool scopes
            // are enforced in the continuation above so discovery stays open
            // to any valid token while account data stays scope-gated. The
            // challenge scopes hint what a NEW client should request.
            resource: mcpResource,
            challengeScopes: [
              'transactions:create',
              'transactions:read',
              'cards:read',
              'transactions:edit',
            ],
            // DPoP replay protection defaults to a store backed by the auth
            // instance's database adapter (serverless-safe across Vercel
            // instances) — no override needed.
          },
        )

        const response = await authorized(request)
        // no-store on EVERY response, including the SDK's own challenges.
        const headers = new Headers(response.headers)
        headers.set('cache-control', NO_STORE)
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        })
      },
    },
  },
})
