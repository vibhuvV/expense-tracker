# Expense Tracker

Personal finance tracker for income, expenses, recurring outflows, budgets, savings goals and net
worth, with rule-based insights, full search/filter, CSV export, a what-if simulator, a financial
health score and a unified trash/edit history. Iteration 1 is manual entry only — no bank integrations.
A ChatGPT/MCP connector (Settings → Integrations) lets a linked user query transactions and dashboard
summaries from chat. Adding transactions requires enabling MCP writes. Use `add_transactions_bulk`
with a `transactions` array of up to 25 entries to import them in one tool call. Each entry uses
the same fields as `add_transaction` and needs its own UUID `requestId`. Reuse that ID with the
same entry details when retrying. The tool returns receipts in input order and rolls back all new
entries in the batch if any entry fails.

Stack: TanStack Start (React) · PostgreSQL 18 + Drizzle ORM · daisyUI 5 on Tailwind CSS ·
TypeScript strict. One full-stack TypeScript codebase.

## Requirements

- Node 26 (see `.nvmrc`; `engines` in `package.json` enforces `>=26 <27`)
- pnpm 12 (pinned via `packageManager`)
- Docker, for the local PostgreSQL 18 container

## Quick start

```bash
pnpm install
docker compose up -d     # Postgres 18; creates expense_tracker + expense_tracker_test
cp .env.example .env     # then set BETTER_AUTH_SECRET (openssl rand -base64 32)
pnpm db:migrate
pnpm dev                 # → http://localhost:3000
```

After signing in, open **Settings → Categories** to manage expense and income categories,
including the defaults seeded at sign-up. Deleting or archiving a category is guarded once
transactions reference it. Open **Transactions** to record income and expenses (press <kbd>n</kbd>
for quick-add), browse by month, and recover entries from the Trash.

## Install Expense Tracker

Open the app over HTTPS. For local testing, use a production build on localhost.

- **Desktop** — In Chrome or Edge, select the install icon in the address bar and confirm.
- **Android** — In Chrome, open the menu and choose **Add to Home screen → Install**.
- **iPhone or iPad** — In Safari, choose **Share → Add to Home Screen**, enable **Open as Web App**
  if shown, then tap **Add**.

The app opens in its own window and requires a connection to access your finances.
If you launch it offline, reconnect and select **Try again**.

## Demo data

```bash
pnpm db:seed --email=you@example.test   # six months of demo transactions
```

Sign up in the app first, then seed that account. Re-running is refused unless you pass `--force`
(dev only; the script refuses to run in production).

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | Vite dev server on port 3000. |
| `pnpm build` | Production build (Nitro output). |
| `pnpm preview` | Serves the production build (e2e runs its own preview on port 3100). |
| `pnpm check` | Typecheck + lint + unit and server tests — the gate before every commit. |
| `pnpm typecheck` | `tsc --noEmit`. |
| `pnpm lint` / `pnpm lint:fix` | ESLint over the repo; `:fix` applies safe fixes. |
| `pnpm format` | Prettier across the repo. |
| `pnpm test` | Vitest run: unit + server + client projects. |
| `pnpm test:watch` | Same suites in watch mode. |
| `pnpm test:e2e` | Playwright: builds, serves on port 3100, tests against `expense_tracker_test`. |
| `pnpm db:generate` | Generate a SQL migration from the Drizzle schema — read the SQL before applying. |
| `pnpm db:migrate` | Apply pending migrations from `drizzle/`. |
| `pnpm db:seed` | Load six months of demo transactions into an existing account (`--email=…`, `--force`; dev only). |
| `pnpm recurring:run` | Run the recurring materialiser once for every user with active rules — what the lazy freshness guard does per user per day. |

## Testing

Four suites ([ADR-0013](docs/DECISIONS/0013-test-strategy.md)): `tests/unit` (pure logic, Node),
`tests/server` (services against real Postgres — needs Docker), `tests/client` (components in a
real browser via Playwright), `tests/e2e` (user flows against a preview build on port 3100). Server tests
use schema-per-process isolation: each test process gets its own Postgres schema, so runs never
share state.

## Environment

Copy `.env.example` to `.env`; env is validated at startup. Groups: `DATABASE_URL` (dev database,
required) · `TEST_DATABASE_URL` (server tests; commented default) · `APP_ORIGIN` + auth variables
(`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `SIGNUPS_ENABLED`) · `EMAIL_PROVIDER` (`console`,
`file`, or `resend`) · optional Google OAuth keys · `CRON_SECRET` (recurring-materialiser route, Phase 4) ·
`MCP_WRITES_ENABLED` (ChatGPT/MCP write gate, default `false`).

Set `CARD_ENTRY_ENABLED=true` for local card setup, purchases, repayments and refunds
after running `pnpm db:migrate`. Historical conversion uses a separate switch and a reviewed
manifest. See the [credit card plan](docs/CREDIT_CARD_IMPLEMENTATION_PLAN.md) and
[repair guide](docs/CARD_PAYMENT_REPAIR.md).
`console` prints verification and reset links in development. For local production previews that
exercise auth, set `EMAIL_PROVIDER=file` and `MAIL_OUTBOX_FILE` to a private, gitignored path.

## Deployment

See the [Vercel deployment guide](docs/VERCEL.md) for the Neon Marketplace database,
GitHub Actions release workflow, and production email setup.

## Troubleshooting

- **`pnpm dev` says "Found another Vite dev process for this project"** — a previous dev server is
  still running (e.g. from another terminal or agent session). Stop it, or kill the PID named in
  the error (`kill <pid>`), then run `pnpm dev` again. Find strays with
  `ps aux | grep "vite dev"`.
- **Tests or e2e complain about Docker** — start the database first: `docker compose up -d`.
- **Client tests die in the Vite dep optimizer on `@tanstack/start-server-core`** — known upstream beta
  skew (`@tanstack/react-start` pins a `start-server-core` whose imports map lacks
  `#tanstack-start-entry`); the `client` project's `optimizeDeps.exclude` in `vitest.config.ts` works
  around it. Leave that exclude in place until upstream aligns (see the comment there for the check).

## Docs

- [PRD](docs/PRD.md) — what to build
- [Architecture](docs/ARCHITECTURE.md) — how it fits together
- [Implementation plan](docs/IMPLEMENTATION_PLAN.md) — order of work
- [Decision log](docs/DECISIONS/README.md) — ADRs
- [Backlog](docs/BACKLOG.md) — unscheduled ideas
- [AGENTS.md](AGENTS.md) — conventions, commands and rules for agents
