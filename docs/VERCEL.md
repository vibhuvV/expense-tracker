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
