/**
 * POST /mcp — the stateless MCP Streamable HTTP endpoint (Phase 10,
 * docs/MCP_IMPLEMENTATION_PLAN.md steps 1-2). THE security boundary here is
 * the OAuth gate: every request must carry a bearer access token issued for
 * this MCP resource (audience-bound, signature/issuer/expiry verified by
 * requireMcpAuth) with the transactions:create scope; cookie-only requests
 * are never authenticated (the session cookie plays no part on this route).
 *
 * - Unauthenticated -> 401 JSON-RPC error with the RFC 9728
 *   WWW-Authenticate challenge so MCP clients start the authorization flow.
 * - Missing scope -> 403 with an RFC 6750 insufficient_scope challenge.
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

export const Route = createFileRoute('/mcp')({
  server: {
    handlers: {
      GET: () => methodNotAllowed(),
      DELETE: () => methodNotAllowed(),
      POST: async ({ request }) => {
        const { auth, mcpResource } = await import('../server/auth')
        const { requireMcpAuth } = await import('@better-auth/mcp')
        const { createMcpFetchHandler } =
          await import('../features/mcp/server/tool')
        const mcp = createMcpFetchHandler()

        const authorized = requireMcpAuth(
          auth,
          // Verified-token continuation: forward the request to the MCP
          // handler with the claims stamped as authInfo, so the tool glue
          // can resolve the user server-side (extra.sub). Never logged.
          async (req, claims) => {
            const scopeClaim =
              typeof claims.scope === 'string' ? claims.scope : ''
            return mcp.fetch(req, {
              authInfo: {
                token: '',
                clientId:
                  typeof claims.client_id === 'string' ? claims.client_id : '',
                scopes: scopeClaim === '' ? [] : scopeClaim.split(' '),
                extra: { sub: claims.sub },
              },
            })
          },
          {
            // Same resource identifier the mcp() plugin issues tokens for
            // (audience binding) and the scope this release writes under.
            resource: mcpResource,
            requiredScopes: ['transactions:create'],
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
