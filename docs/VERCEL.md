# Deploy to Vercel

The Vercel project is `vibhuvvs-projects/expense-tracker`. The Neon Marketplace
database `expense-tracker-db` is connected to Production. The app uses the pooled
`DATABASE_URL` injected by Neon. The migration job uses the direct
`DATABASE_URL_UNPOOLED` so migrations run outside the connection pooler.

## GitHub Actions

In the repository settings, create a GitHub Actions environment named
`production`. Set its deployment branch rule to allow only `main`, then add
these environment variables and secrets.

| Name | Type | Value |
| --- | --- | --- |
| `VERCEL_ORG_ID` | Variable | `team_j4iqiOnRsEipAMwBX4cJ8LqV` |
| `VERCEL_PROJECT_ID` | Variable | `prj_NMQqrnX4IaGmGr4NxR7xA0riwBaL` |
| `APP_ORIGIN` | Variable | Canonical production URL, for the GitHub deployment link |
| `VERCEL_TOKEN` | Secret | Vercel deployment token scoped to the project |
| `DATABASE_URL_UNPOOLED` | Secret | Direct production connection string from the Neon integration |

Keep Vercel Git-triggered deployments disabled. Pull requests run against a
disposable Postgres instance. On `main`, the release job runs after typecheck,
lint, tests (unit, server, browser and E2E), build and dependency audit pass. It
builds the Vercel artifact, applies pending Drizzle migrations, then deploys the
artifact. A manual dispatch on `main` runs the same checks and release steps.

Production releases run one at a time. Keep migrations compatible with the
previous deployment, which continues serving traffic while migrations run.
Vercel rollback restores the application artifact. Handle database rollback
separately.

## Vercel production settings

Vercel supplies the production domain through `VERCEL_PROJECT_PRODUCTION_URL`.
Set `APP_ORIGIN` explicitly if the app should use a different canonical domain.
Set `BETTER_AUTH_SECRET` to a generated production-only value. `BETTER_AUTH_URL`
defaults to the canonical origin.

To enable verified email registration and password resets, set
`EMAIL_PROVIDER=resend`, `RESEND_API_KEY` (secret, sending access) and
`RESEND_FROM` (sender on a verified Resend domain). Then set
`SIGNUPS_ENABLED=true` and redeploy.

## MCP connector

`POST /mcp` is a public bearer-token endpoint (the ChatGPT/MCP connector,
[ADR-0017](DECISIONS/0017-external-mcp-surface.md)), discoverable by MCP clients
through RFC 9728 protected-resource metadata at `/.well-known/oauth-protected-resource/mcp`
and `/.well-known/oauth-protected-resource`. The endpoint uses bearer tokens.
Migrations `0008`–`0010` ship with this phase (the Better Auth OAuth-provider
tables, request ledger and per-user rate limits); the release job applies them as usual
before the new build takes traffic.

The initial OAuth challenge requests transaction creation and reading, payment
account reading (`cards:read`) and payment corrections (`transactions:edit`).
Existing grants keep their permissions. A client can request a subset at link
time. Refresh the tool list after deployment. If payment permissions are absent,
request payment account listing first, then a payment correction. Check for
the corresponding permissions when ChatGPT prompts for additional consent.
For ChatGPT, a denied call returns a tool error with `mcp/www_authenticate`
in the result metadata. HTTP 200 alone does not indicate a successful edit.

Deploy with `MCP_WRITES_ENABLED=false` (the default). Verify the resource metadata returns HTTP
200, link an eligible ChatGPT workspace via OAuth, confirm reads work, and confirm
`add_transaction` and `add_transactions_bulk` return the disabled result. Verify ChatGPT reuses `requestId` on retries before
setting `MCP_WRITES_ENABLED=true` in Vercel and redeploying for the pilot. If ChatGPT generates a
new key on retry, implement a server-issued draft ID first. The flag applies to the deployment.
