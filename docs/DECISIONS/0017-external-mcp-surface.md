# ADR-0017 · External MCP surface (OAuth resource model)

_Status: accepted (2026-12-16)_

## Context
ChatGPT (or any MCP client) calls `POST /mcp` with bearer tokens: no browser, no cookie session, no
CSRF context. The route needs its own auth plane that reuses Better Auth and the existing services,
stays safe on stateless serverless instances, and lets Disconnect kill outstanding tokens instantly.
Background: [MCP research](../MCP_RESEARCH.md) · [connector plan](../MCP_IMPLEMENTATION_PLAN.md).

## Decision
Better Auth `mcp()` + `jwt()` (ADR-0003) is the auth plane. `/mcp` is the ONLY bearer-token route —
cookie sessions and CSRF middleware never apply to it, and reviews must keep the two auth modes
(cookie session vs bearer resource) distinct.

- Access tokens are audience-bound to the MCP resource: `mcpResource`, derived from `BETTER_AUTH_URL`
  and validated at startup (`src/server/auth.ts`). The JWT plugin's `/token` route is disabled
  (`disabledPaths`); client identification is CIMD only (DCR off — MCP deprecates it); refresh
  rotation is strict (`refreshTokenReuseInterval: 0`).
- Better Auth serves authorization-server metadata at `/api/auth/.well-known/oauth-authorization-server`.
  The two origin-root protected-resource metadata routes delegate to its MCP plugin with
  `Cache-Control: no-store`. The bearer challenge advertises `/.well-known/oauth-protected-resource/mcp`,
  and `/.well-known/oauth-protected-resource` serves the same document.
- Gate order per request, all before JSON-RPC dispatch: token verify (401 RFC 9728 challenge) →
  active consent row (a disconnected grant answers 401 `invalid_token`) → per-user DB rate limit on
  `tools/call` (30/h, discovery exempt) → per-tool scope (`transactions:create` for `add_transaction`,
  `transactions:read` for the read tools) with RFC 6750 `insufficient_scope` step-up challenges.
- Stateless JSON-RPC only (MCP SDK 2.5.0, 2026-07-28 protocol, `legacy: 'reject'`, GET/DELETE → 405,
  no SSE sessions): requests never share state across instances. Writes are exactly-once via the
  `mcp_requests (user, request_id)` ledger (argument digest, same-transaction claim), enabled by
  `MCP_WRITES_ENABLED` (default `false`).

**Tables.** The eight `oauth_*`/`jwkss` tables are Better Auth-managed — exempt from the ADR-0004
ownership contract. The plugin owns their column contract: plugin upgrades may change columns, so
migrations are regenerated deliberately and read before applying. `mcp_requests` and
`mcp_rate_limits` are application-owned under the full ownership contract.

## Why
The MCP spec deprecates DCR and requires resource-bound tokens; the JWT plugin's on-demand session
JWTs are exactly the session-JWT/access-token confusion to avoid. The DB-backed grant check makes
revocation effective across instances immediately; the ledger makes client retries safe without
touching the browser write path.

## Alternatives rejected
- Cookie sessions on `/mcp`: no standard MCP client speaks cookies; the CSRF model does not transfer.
- SSE / stateful sessions: instances share nothing, so a stateful transport breaks serverless scale.
- Tool-level `securitySchemes`: NOT available in MCP SDK 2.5.0. Recorded deviation: per-tool
  enforcement is the route-level challenge (built directly in `gate.ts` — the plugin's thrown-error
  translation does not survive the build's chunk split); a `requireScopes()`-style mechanism is a
  candidate for a later slice.

## Consequences
- Disconnect deletes the consent row AND the provider's token rows in one transaction: outstanding
  access tokens die immediately (pinned by tests).
- Reviews of `/mcp` changes check the bearer gate, not session middleware — and vice versa.
- `MCP_WRITES_ENABLED=false` keeps discovery, account linking and authorized reads available while
  disabling transaction creation through MCP.

Cross-references: [ADR-0003](0003-better-auth.md) (auth) · [ADR-0004](0004-ownership-enforcement.md)
(ownership) · [ADR-0012](0012-toolchain-pins.md) (pins: `@better-auth/mcp` 1.7.30,
`@modelcontextprotocol/server` 2.5.0).
