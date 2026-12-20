# Expense Tracker — project guide

Personal finance web app for tracking income, expenses, recurring outflows, budgets, savings goals and
net worth, with rule-based insights, full search/filter, CSV export, a what-if simulator, a financial
health score and a unified trash/edit history. Iteration 1 is manual data entry only (no bank integrations).
One full-stack TypeScript codebase: TanStack Start + PostgreSQL (Drizzle ORM) + daisyUI on Tailwind CSS.

**Status:** Phases 0–8 (foundations, auth, categories, transactions, recurring engine, dashboard
and insights, budgets and goals, net worth, power features) are merged to `main` — the application
is functionally complete for local use. Production releases use GitHub Actions, Vercel, and Neon
as described in the [Vercel deployment guide](docs/VERCEL.md). Other Phase 9 hardening work remains deferred.
Order of work: [Implementation plan](docs/IMPLEMENTATION_PLAN.md).

Read next: [PRD](docs/PRD.md) (what to build) → [Architecture](docs/ARCHITECTURE.md) (how it fits together)
→ [Implementation plan](docs/IMPLEMENTATION_PLAN.md) (order of work). Decisions: [ADR log](docs/DECISIONS/README.md).
Sub-agent roster and handoff rules: [docs/AGENTS.md](docs/AGENTS.md). Unscheduled ideas: [BACKLOG](docs/BACKLOG.md).

## Commands

| Task | Command |
| --- | --- |
| Install (Node 26, see `.nvmrc`) | `pnpm install` |
| Start Postgres (Docker) | `docker compose up -d` |
| First-time setup | `cp .env.example .env` then `pnpm db:migrate` |
| Dev server | `pnpm dev` → http://localhost:3000 |
| All fast checks (typecheck, lint, unit + server tests) | `pnpm check` |
| Typecheck / lint / format | `pnpm typecheck` · `pnpm lint` · `pnpm format` |
| Tests (unit + server + client) / watch | `pnpm test` · `pnpm test:watch` |
| End-to-end (Playwright) | `pnpm test:e2e` |
| New migration after a schema change | `pnpm db:generate` → read the SQL → `pnpm db:migrate` |
| Demo data for your dev user (`--email=…`; add `--force` to replace) / run the recurring engine once | `pnpm db:seed` · `pnpm recurring:run` |

Never commit unless `pnpm check` is green. Pre-commit runs lint-staged + typecheck; pre-push runs tests.

## Architecture in one minute

- **Flow:** route (`src/routes/*`, thin) → server function (`src/features/<f>/server/functions.ts`) → service
  (`service.ts`: business rules, ownership, revisions) → repository (`repo.ts`: the only place that queries
  tables) → PostgreSQL via Drizzle. No business logic in routes or components.
- **Server functions** are literal `createServerFn({ method: 'POST' }).middleware([sessionMiddleware])…` chains
  (see `src/server/server-fn.ts`). A `beforeLoad` guard is UX only; the server function is the security boundary.
- **`src/start.ts`** holds global middleware: security headers, CSRF (`createCsrfMiddleware`), session loading.
- **Auth:** Better Auth (Drizzle adapter, DB sessions, httpOnly cookie) mounted at `/api/auth/*`. Server functions are
  literal `createServerFn` chains that attach `sessionMiddleware` from `src/server/server-fn.ts` (ADR-0004).
- **Recurring engine:** `src/features/recurring/` — pure date functions plus an idempotent materialiser guarded
  by `users.last_recurring_run_on`; see [Architecture §6](docs/ARCHITECTURE.md#6-recurring-transaction-engine).
- **Feature folders:** `schema.ts` (Zod contracts, shared), `server/`, `components/`. Shared UI in `src/components/`.

## Conventions

- TypeScript strict. Zod schemas in each feature's `schema.ts` are the single source of truth for data that
  crosses a boundary (`z.infer` for types). Drizzle types stay inside repositories and services.
- TanStack Form with Zod schemas for forms; TanStack Query for server state (keys per feature, one
  invalidation helper per aggregate).
- Small functions, clear names, comment the *why* of non-obvious logic, no dead code, no speculative features
  (put ideas in `docs/BACKLOG.md`).
- Errors: throw `AppError(code, message)` from `src/lib/errors.ts` with a user-readable message.
- Lists are cursor-paginated (50 per page). Filters live in URL search params.
- Mobile-first daisyUI components; every input has a label; modals trap focus; charts have a text alternative.
- Icon actions use the shared `TooltipButton` with an accessible name. Keep essential instructions visible for touch users.
- Every schema change ships a migration; foreign keys and constraints are mandatory. `pnpm db:migrate` commits
  each migration file separately. Put PostgreSQL enum additions in an earlier file than constraints that use them.

## Security rules

- Validate all input server-side with Zod; re-check invariants in the service (amount > 0, ownership).
- Ownership is enforced in the data-access layer: every query and mutation takes a `Scope { userId }` and goes
  through `owned()`; child tables use composite foreign keys `(parent_id, user_id)`.
- Secrets only via env (`.env.example` committed, `.env` ignored); env is validated at startup (`src/lib/env.ts`).
- Never log amounts, notes, emails, tokens or passwords; log user id, action and a request id only.
- Authenticated responses send `Cache-Control: no-store`. Mutating server functions use POST.
- Prefer a well-tested package over hand-rolled logic and pin it exactly (ADR-0012 as amended); swapping the core stack, changing auth, or any destructive migration needs owner approval first.

## Money rules

- Amounts are integer minor units (paise): `bigint` in Postgres, `number` in TypeScript. Never floats, never JS `bigint`.
- Every amount column sits next to a `currency char(3)`. Never sum across currencies.
- Parse input only with `parseAmount()`; format only with `formatMoney()` (`src/lib/money.ts`).
- Aggregate in SQL and cast (`SUM(amount_minor)::bigint`); check `Number.isSafeInteger` on results.
- Dates are ISO `YYYY-MM-DD` strings (Postgres `date`); "today" is computed on the server in the user's
  timezone with `src/lib/dates.ts`. Never use JS `Date` for calendar days. Render days only through
  `formatDay` / `formatDayHeading` (`src/components/format.ts`) in the user's `date_format` — no `Intl`
  for calendar days.

## Testing

- `tests/unit` (pure logic), `tests/server` (services against a real Postgres, isolated schema per process),
  `tests/client` (components in a browser), `tests/e2e` (three critical flows). Docker must be running.
- Write tests with the feature. TDD for the recurring engine, budgets, insight rules, money and dates.
- Every service has a two-user isolation test: user A cannot read or modify user B's rows.

## Git

- One branch per phase (`phase/<n>-<slug>`), small atomic commits, conventional messages
  (`feat:`, `fix:`, `chore:`, `docs:`, `test:`). Never commit a broken build.

## Definition of done (per task)

`pnpm check` passes · acceptance criteria met · tests written and passing · security-relevant changes reviewed
by the security reviewer · docs and this file updated if conventions changed · committed.
