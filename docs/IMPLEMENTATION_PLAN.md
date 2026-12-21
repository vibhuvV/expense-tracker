# Implementation plan — Expense Tracker, iteration 1

This file is the source of truth for the *order of work*. [PRD](PRD.md) defines *what*, [ARCHITECTURE](ARCHITECTURE.md) defines *how*.
Tick the progress table at the end when a phase is done, and append a five-line summary under it.

Next proposal after credit cards — [Investment contributions and spending](INVESTMENT_IMPLEMENTATION_PLAN.md).

Next: the [P0 implementation plans](P0_IMPLEMENTATION_PLANS.md) from the
[product roadmap](NEW_FEATURES_PRD.md) — owner-approved with decisions D1–D11 on 2026-12-21.
**Release A is complete:** FIN-01 (reporting contract, merged 2026-12-21) and FIN-02a (budget
at-limit state, merged 2026-12-22). Pick up **BUD-01** (Release B) and **PAY-01** slices a–c
(Release C) per the [P0 index](P0_IMPLEMENTATION_PLANS.md); they may run concurrently.

## How each phase runs

1. The orchestrator turns the task table into briefs and assigns owners ([docs/AGENTS.md](AGENTS.md)).
2. Owners build inside their allowed file sets. Tasks run in the listed order; "⏩ X" in the Order column means the task may run concurrently with task X because their file sets are disjoint. A contract (`schema.ts` + `functions.ts` signatures) is always written before the UI that consumes it.
3. The test engineer adds edge-case tests, the code reviewer reviews the diff, and the security reviewer audits phases marked 🔒.
4. The orchestrator runs `pnpm check`, `pnpm test` and `pnpm test:e2e`, fixes or sends back, merges `phase/<n>-<slug>` into `main`, ticks the table and syncs docs.
5. Five lines to the owner: what was built · key decisions · how to verify manually · what to learn · open risks.

**Owners.** ORCH orchestrator · ARCH architect · BE backend engineer · FE frontend engineer · TE test engineer · SEC security reviewer · CR code reviewer · DOCS docs keeper.

**Stop and ask the owner before:** changing the approved architecture or stack · adding a dependency · any destructive migration or data rewrite · any other deviation that takes more than about 30 minutes to reverse. New ideas go to [BACKLOG](BACKLOG.md), never into the current phase.

## Phases at a glance

| Phase | Delivers | Depends on | Security audit |
| --- | --- | --- | --- |
| 0 Foundations | Repo, toolchain, DB, tests, CI, theming, shell, hardening middleware | — | no |
| 1 Auth and authorization | Sign-up, verification, login, reset, Google flag, ownership boundary, seeded categories | 0 | 🔒 |
| 2 Categories | Category management UI and service | 1 | no |
| 3 Transactions and quick-add | Transactions, tags, trash, history, quick-add, demo data | 2 | no |
| 4 Recurring engine and upcoming bills | Rules, ledger, materialiser, cron, calendar, settings | 3 | 🔒 |
| 5 Dashboard and insights | KPIs, charts, insight rules | 4 | no |
| 6 Budgets and goals | Budgets with 80/100 % warnings, savings goals | 5 | no |
| 7 Net worth | Accounts, snapshots, net-worth chart | 6 | no |
| 8 Power features | Search/filter, CSV export, simulator, health score, history UI | 7 | no |
| 9 Hardening and deployment | Audits, performance, accessibility, deployment guide | 8 | 🔒 |

---

## Phase 0 — Foundations

**Goal.** A repository where every later phase can start immediately: reproducible toolchain, database, test harness, CI, theming, app shell and security middleware.
**Branch.** `phase/0-foundations`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 0.1 | `git init` on `main`; commit the approved docs and agent definitions that are already in the folder; `.gitignore`, `.env.example`, `.nvmrc` (Node 26), `engines` and `packageManager` fields | ORCH | first |
| 0.2 | Scaffold with the official scaffolder (`pnpm create @tanstack/start`; run `--help` first and use non-interactive flags). Keep only what we use. Pin TypeScript ~6.0.3, strict `tsconfig`. Confirm `pnpm dev` serves the scaffold | BE | after 0.1 |
| 0.3 | Docker Compose with `postgres:18` (volume, healthcheck, `expense_tracker` and `expense_tracker_test` databases); `src/lib/env.ts` (Zod-validated, fails fast); `src/db/client.ts` (node-postgres pool, server-only, one instance); `drizzle.config.ts`; `db:generate` and `db:migrate` scripts | BE | ⏩ 0.4 |
| 0.4 | Install every dependency named in Architecture §1 with exact versions (ADR-0012) — Tailwind CSS 4 + daisyUI 5 with `src/styles/app.css` (`@import "tailwindcss"; @plugin "daisyui";`), TanStack Query / Form / zod-adapter, Zod, Recharts, lucide-react, the test and tooling packages — so later phases need no installs | BE | ⏩ 0.3 |
| 0.5 | Test harness: Vitest with projects `unit` (node), `server` (node + PostgreSQL), `client` (browser via `@vitest/browser-playwright`); `tests/helpers/db.ts` (one schema per process through a pool `connect` hook, migrations, truncation); Playwright config with `webServer`; one smoke test per project | BE | after 0.3 |
| 0.6 | `src/start.ts`: security headers, `createCsrfMiddleware({ filter: ctx => ctx.handlerType === 'serverFn' })`, request id, error mapping (`src/lib/errors.ts`); `src/server/server-fn.ts` with `publicFn()`; `GET /api/health`; lint ban on direct `createServerFn` | BE | ⏩ 0.5 |
| 0.7 | Theming and shell: custom light and dark daisyUI themes; theme toggle (light / dark / system, persisted, applied before first paint); `AppShell` (sidebar from `md`, bottom tab bar on mobile); shared `PageHeader`, `EmptyState`, `Money`, `ConfirmDialog`, `LoadingSkeleton`; error, pending and not-found boundaries; placeholder pages | FE | after 0.4 |
| 0.8 | Quality gates: ESLint flat config (`@tanstack/eslint-config` + import-boundary rules from Architecture §3), Prettier, `.editorconfig`; lefthook + lint-staged (pre-commit: lint-staged + typecheck; pre-push: tests); scripts `check`, `typecheck`, `lint`, `format`, `test`, `test:watch`, `test:e2e` | BE | ⏩ 0.7 |
| 0.9 | GitHub Actions CI: Postgres service → install (frozen lockfile) → `db:migrate` → typecheck → lint → unit + server tests → build → client tests + E2E → `pnpm audit --audit-level high` | BE | after 0.8 |
| 0.10 | README quick start; run every command listed in the root `AGENTS.md` and fix any that is wrong | DOCS | last |
| 0.11 | Smoke-test the roster: launch each agent once with a trivial task and confirm its permissions behave as intended (reviewers cannot edit, builders are confined to their paths) | ORCH | after 0.8 |

**Acceptance criteria**
- From a fresh clone: `pnpm install` → `docker compose up -d` → `cp .env.example .env` → `pnpm dev` shows the themed shell at http://localhost:3000, in under 10 minutes.
- Every dependency in Architecture §1 is installed and pinned exactly; nothing else is installed.
- Each roster agent was launched once and behaved within its permissions.
- `pnpm check`, `pnpm test` and `pnpm test:e2e` pass locally. The CI workflow is present and valid (it runs on the first push to GitHub).
- The theme toggle works and persists with no flash on reload. At a 375 px viewport the bottom tab bar is shown.
- Responses carry the security headers. A cross-site request to a server function is rejected. `GET /api/health` returns 200.
- The app refuses to start with missing or invalid env. `.env` is ignored and `.env.example` lists every variable.

**Tests required**
- One smoke test per project (proves the harness itself).
- `src/lib/env.ts` unit tests (valid, missing, malformed).
- Server tests: health route, security headers, CSRF rejection of a cross-site server-function call.

**Verify manually**
- [ ] Time a clean clone to a running app (stopwatch, target < 10 minutes).
- [ ] Toggle light / dark / system and reload: no flash, choice kept.
- [ ] Narrow the window to phone width: bottom tabs appear, content fits without horizontal scrolling.
- [ ] `curl -sI http://localhost:3000/` shows the security headers; `curl http://localhost:3000/api/health` returns `{"status":"ok"}`.
- [ ] Remove `DATABASE_URL` from `.env` and start: a clear error names the missing variable.

**What to learn.** Vite environments (why there are separate client and server bundles) · ESLint flat config · Docker Compose healthchecks.

---

## Phase 1 — Auth and authorization 🔒

**Goal.** A visitor can sign up, verify, log in and reset a password; every later feature inherits a server boundary that cannot be bypassed and an ownership model the database enforces.
**Branch.** `phase/1-auth`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 1.1 | Check the auth schema and the `Scope` / `owned()` contract against ADR-0003 and ADR-0004; adjust the docs if the libraries require it | ARCH | first |
| 1.2 | Better Auth in `src/server/auth.ts`: email + password (`requireEmailVerification`), verification and reset mails, Google when configured, rate limit (enabled explicitly; database storage in production; 3-per-10 s custom rules for sign-in and sign-up), `trustedOrigins`, telemetry off, `databaseHooks.user.create.after` seeds defaults; Drizzle adapter; `tanstackStartCookies()` last; `src/db/schema/auth.ts`; first migration; server route `src/routes/api/auth/$.ts` | BE | after 1.1 |
| 1.3 | Mailer `src/server/mailer.ts` with `console` and `file` providers (ADR-0014) | BE | ⏩ 1.2 |
| 1.4 | Categories data layer: `src/db/schema/categories.ts`, `src/features/categories/defaults.ts` (13 expense + 5 income seeds with colour, icon and fixed flag), `repo.ts`, `service.ts` (`listCategories`, `createCategory`), `functions.ts` | BE | after 1.2 |
| 1.5 | Security boundary: `src/db/owned.ts`; `sessionMiddleware` + `runProtected()` in `src/server/server-fn.ts` and the first literal-chain server functions (session → 401 → handler with `context.scope`, per Architecture §7); `requireSession(headers)` for server routes; `Cache-Control: no-store` on authenticated responses | BE | after 1.4 |
| 1.6 | Auth UI: Better Auth client; `/login`, `/signup`, `/verify-email`, `/forgot-password`, `/reset-password`; `_authed` layout with `beforeLoad` redirect to `/login?redirect=`; user menu with sign-out; conditional Google button; `SIGNUPS_ENABLED=false` state; friendly error messages; `/dashboard` placeholder | FE | after 1.5 |
| 1.7 | Tests: auth flows over HTTP, unauthenticated protected function → 401, two-user isolation harness for categories, schema-guard test, cross-site rejection | TE | ⏩ 1.6 |
| 1.8 | End-to-end #1: sign-up → verify (link read from the mail outbox) → log out → log in → reset password | FE | after 1.6 |
| 1.9 | Security audit #1 and code review; fixes | SEC, CR | last |

**Acceptance criteria**
- AC1.1–AC1.10 of the PRD hold (each covered by a test or a listed manual check).
- A new account has the 18 seeded categories and INR / Asia-Kolkata defaults.
- Logged-out access to a protected page redirects to `/login` and returns to the original page after login.
- Without a session every protected server function returns 401. Phase 2's built-preview HTTP test verifies this on the create-category function (see [backlog #23](BACKLOG.md)). User B cannot list, read or modify user A's categories (automated test).
- The verification link is visible in the dev console and in the E2E outbox file.

**Tests required**
- Auth over HTTP: sign-up; duplicate-email response identical to a fresh sign-up; unverified sign-in blocked; verify; sign-in; sign-out; reset flow; rate limit on repeated failures.
- `protectedFn` without session → 401. `requireSession` on a server route without session → 401.
- Isolation: for every categories service function, user B gets an empty result or 404 for user A's ids.
- Schema guard: every application table has `user_id`, `unique (id, user_id)` and composite foreign keys.
- Cross-site server-function call is rejected (CSRF).

**Verify manually**
- [ ] Sign up in the browser; read the verification link in the `pnpm dev` console; open it; log in.
- [ ] Enter a wrong password: one generic message, no hint about the account.
- [ ] Open `/dashboard` while logged out: redirected to `/login`, then back to `/dashboard` after login.
- [ ] Set `SIGNUPS_ENABLED=false`, restart: sign-up page shows "Sign-ups are closed".
- [ ] Leave Google credentials unset: no Google button appears.

**What to learn.** Cookie sessions versus tokens · what an auth library does for you (hashing, origin checks, enumeration protection) · how to write two-user authorization tests.

---

## Phase 2 — Categories

**Goal.** Full control over categories with the delete-safety rules of AC2.4 and AC2.5.
**Branch.** `phase/2-categories`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 2.1 | Service: `create` (unique per user and kind, case-insensitive), `update` (name, colour, icon, fixed flag), `archive`, `unarchive`, `delete` (refused, with counts, while referenced), `reorder`; Zod contracts; server functions | BE | first |
| 2.2 | Settings → Categories page: tabs for expense and income, cards with colour, icon and usage; add / edit dialog (name, 12-colour palette, icon picker, fixed toggle); archive / unarchive; delete confirmation; empty state | FE | after 2.1 |
| 2.3 | Service tests (uniqueness, archive round trip, delete rules, validation) and a component test for the dialog | TE | ⏩ 2.2 |
| 2.4 | Code review | CR | last |

**Acceptance criteria**
- AC2.1–AC2.3 and AC2.6–AC2.7 hold.
- AC2.4's "blocked while rules or budgets use it" is wired in Phase 4 and Phase 6, when those tables exist; AC2.5's transaction check and the "Move N transactions to…" flow are wired in Phase 3 task 3.3 and 3.5. Until then the guards count zero references and the UI copy states it.
- Renaming a seeded category is reflected immediately in every picker.

**Tests required.** Uniqueness ignores case and is scoped per kind · archive hides from pickers but keeps the row · delete succeeds only when unreferenced · input validation (length, colour format).

**Verify manually**
- [ ] Add "Kids" as an expense category with a colour and icon; add "kids" again: rejected with a clear message.
- [ ] Rename "Food & Dining" to "Eating out": the picker shows the new name everywhere.
- [ ] Archive "Travel": it disappears from pickers and can be restored.

**What to learn.** Database constraints as invariants (unique expressions, foreign keys) · seeding per-user defaults.

---

## Phase 3 — Transactions and quick-add

**Goal.** The core loop of the app: record, find, fix and recover income and expenses in seconds.
**Branch.** `phase/3-transactions`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 3.1 | Schema `transactions`, `tags`, `transaction_tags`, `entity_revisions`; migration | BE | first |
| 3.2 | `src/lib/money.ts` (`parseAmount`, `formatMoney`, `sumMinor`) and `src/lib/dates.ts` (`todayIn`, `monthRange`, `addMonths`, ISO validation), written test-first | BE, TE | ⏩ 3.1 |
| 3.3 | Transactions service: `create`, `update`, `softDelete`, `restore`, `purge`, `list` (cursor pagination; month, kind, category, tag, text and recurring filters), `listTrash`, `listRevisions`; revision writer; wire the category delete guard and `reassignTransactions`; Zod contracts; server functions; invalidation helper | BE | after 3.1, 3.2 |
| 3.4 | Demo data: `src/db/seed.ts` and `pnpm db:seed` (dev only) — six months, about 400 transactions, tags | BE | after 3.3 |
| 3.5 | Transactions page: list grouped by day with day totals, "Load more", month navigation and type filter in the URL; create / edit dialog with TanStack Form; detail view with history panel; Trash page; tags input with suggestions | FE | after 3.3 |
| 3.6 | Quick-add: `n` shortcut, floating button on mobile, recent categories, focus trap, Escape to close | FE | after 3.5 |
| 3.7 | Service tests, component tests, end-to-end #2 (quick-add → edit → delete → restore) | TE, FE | ⏩ 3.6 |
| 3.8 | Code review | CR | last |

**Acceptance criteria**
- AC3.1–AC3.8 and AC4.1–AC4.5 hold; AC2.5 now holds end to end (delete with reassignment, never orphaned).
- Reports elsewhere are unaffected by deleted rows (verified again in Phase 5).
- `pnpm db:seed` populates a convincing six months for the signed-in dev user.

**Tests required**
- Money: Indian grouping, `₹` and commas stripped, more than two decimals rejected, negative and zero rejected, exact formatting.
- Dates: `todayIn` at the UTC boundaries for Asia/Kolkata and a daylight-saving zone; month ranges across year ends.
- Service: validation matrix; a category of the wrong kind or another user's → 404; soft-deleted rows excluded from lists and counts; cursor pagination is stable when new rows arrive; tags normalised; every mutation writes a revision.
- Component: form validation messages; quick-add keyboard behaviour.

**Verify manually**
- [ ] Quick-add ₹1,20,000.50 with `n` → Enter: appears at the top without a page reload; stopwatch under 5 seconds.
- [ ] Enter `12.345`: rejected with "At most 2 decimals". Enter `-5`: rejected.
- [ ] Filter to last month, then change the type filter: the URL updates; reload keeps the filters.
- [ ] Delete a transaction: it leaves the list and appears in Trash; restore brings it back with its history intact.
- [ ] Run `pnpm db:seed` and browse six months of data on a phone-width viewport.

**What to learn.** TanStack Form with Zod · URL as UI state (search params) · cursor pagination · why money must never be a float.

---

## Phase 4 — Recurring engine and upcoming bills 🔒

**Goal.** Rules that post real transactions reliably and idempotently, plus the upcoming-bills calendar and the settings the engine depends on.
**Branch.** `phase/4-recurring`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 4.1 | Pure engine `src/features/recurring/engine/schedule.ts`: `occurrencesBetween`, `nextOccurrence`, `dueDatesForRule` — written test-first | BE, TE | first |
| 4.2 | Schema `recurring_rules`, `recurring_occurrences`; migration | BE | ⏩ 4.1 |
| 4.3 | Materialiser `server/materialize.ts` (ledger-first insert, one transaction per rule, failure isolation, day stamp); freshness hook in `sessionMiddleware`; `POST /api/cron/recurring` (secret, 404 when unset); `pnpm recurring:run` | BE | after 4.1, 4.2 |
| 4.4 | Rules service: `create` (`generate_from_date = max(start_date, today)`), `update` (schedule edits never backfill), `pause`, `resume`, `cancel`, `list` (next due, yearly cost), `createFromTransaction`; revisions; contracts; server functions | BE | after 4.3 |
| 4.5 | Upcoming projection `server/upcoming.ts` (next 30 days and month grid) with its server function | BE | after 4.4 |
| 4.6 | Recurring page (list by status, next due, yearly cost, create / edit dialog, pause / resume / cancel, "Make recurring" on a transaction); Calendar page (next 30 days and month grid); recurring badge and link on transactions; Settings page (name, time zone, theme — **when `time_zone` becomes user-settable, route loaders must supply "today" in the user's zone; the client-side `routeToday` fallback from Phase 3 (ADR-0006 note) must be removed**); category archive guard for active rules | FE | after 4.5 |
| 4.7 | Materialiser and projection tests; end-to-end #3 (rule starting today → shows in upcoming → posts its first transaction) | TE, FE | ⏩ 4.6 |
| 4.8 | Security audit #2 (cron secret, no unscoped access) and code review | SEC, CR | last |

**Acceptance criteria**
- AC5.1–AC5.10, AC6.1–AC6.5 and AC17.1–AC17.2 hold; AC2.4 is now fully wired.
- Running the materialiser twice, or five times concurrently, produces identical data.
- After a six-week gap every missed occurrence exists with its original due date.
- The cron route returns 404 when `CRON_SECRET` is unset and 401 for a wrong secret.

**Tests required** (the heart of the project — all against a real database with an injected `now`)
- Schedule: 31st → 28 Feb → 31 Mar; 30th in February; 29 Feb yearly across leap years; quarterly from the 31st; weekly across month and year boundaries; inclusive bounds; empty range when `from > to`.
- Materialiser: idempotency (run twice); five concurrent runs; six missed weeks; pause and resume on the same day; resume mid-month without backfill; end date inclusive; cancelled rule; amount change after generation leaves past transactions untouched; no backfill before creation; a soft-deleted generated transaction is not regenerated; user A's run never touches user B; a throwing rule does not block others; the day stamp prevents a second run.
- Projection: only active rules, end dates respected, exactly 30 days.

**Verify manually**
- [ ] Create "Rent", monthly on the 31st, starting today: it appears in Upcoming and its first transaction is posted on the next page load.
- [ ] Create a monthly rule starting two months ago: only today's occurrence is created (the form explains why).
- [ ] Pause a rule: it disappears from Upcoming. Resume: it returns with a due date of today or later.
- [ ] Change the amount of a rule: the already-posted transaction keeps the old amount.
- [ ] Run `pnpm recurring:run` twice: "0 created" the second time.

**What to learn.** Idempotency and the ledger pattern · testing a pure core separately from an impure shell · calendar arithmetic and time zones · race conditions and unique constraints.

---

## Phase 5 — Dashboard and insights

**Goal.** Answer "where does my money go?" for any month with SQL-computed numbers and rule-based insight cards.
**Branch.** `phase/5-dashboard`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 5.1 | Read models `features/insights/server/queries.ts`: monthly KPIs, 12-month series, by category, fixed vs variable, deltas; Zod DTOs; server functions with a month parameter | BE | first |
| 5.2 | Insight rules (pure functions) and thresholds — written test-first | BE, TE | ⏩ 5.1 |
| 5.3 | Dashboard route: month selector, KPI cards, charts in a `ClientOnly` boundary, insight cards with "Why am I seeing this?", upcoming-bills widget; skeletons and empty state | FE | after 5.1, 5.2 |
| 5.4 | Chart accessibility (hidden table per chart) and light / dark QA | FE | after 5.3 |
| 5.5 | Read-model tests on a fixture with known sums; rule tests; record `EXPLAIN` for the main queries | TE | ⏩ 5.4 |
| 5.6 | Code review | CR | last |

**Acceptance criteria**
- AC7.1–AC7.7 hold. KPIs equal the sums of the listed transactions for the chosen month.
- A month without data shows the empty state; a slow response shows skeletons, never a blank screen.
- Every chart has a text equivalent and reads correctly in both themes.

**Tests required.** KPIs and series against a seeded fixture with hand-computed sums · soft-deleted rows excluded · generated transactions included · each insight rule fires at its threshold and not below it · fixed vs variable classification.

**Verify manually**
- [ ] `pnpm db:seed`, open the dashboard: KPIs match a manual sum of the month's transactions in the list page.
- [ ] Step to the previous month and back; use "Today".
- [ ] Add one unusually large expense: a "large transaction" card appears with a working link.
- [ ] Check every chart with the theme toggled.

**What to learn.** SQL aggregation (`group by`, `date_trunc`, window functions) · read models versus CRUD models · accessible charts.

---

## Phase 6 — Budgets and goals

**Goal.** Monthly budgets per category with warnings at 80 % and 100 %, and manual savings goals. *(Amended by FIN-02: a budget used to exactly 100 % is "At limit"; only a spend above the limit is Over.)*
**Branch.** `phase/6-budgets-goals`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 6.1 | `budgets` schema and migration; service (`setBudget` with `effective_from`, `remove`, `listForMonth` with spent and status); contracts; server functions; category archive guard for budgets | BE | first |
| 6.2 | Budgets page (progress bars, OK / Warning / Over, unbudgeted list with one-click set); dashboard budget strip; warning cards | FE | after 6.1 |
| 6.3 | `savings_goals`, `goal_entries` schema and migration; service (create, update, archive, achieve, add / withdraw entry, progress and required monthly saving); contracts; server functions | BE | ⏩ 6.2 |
| 6.4 | Goals page and dashboard widget | FE | after 6.3 |
| 6.5 | Tests and code review | TE, CR | last |

**Acceptance criteria**
- AC8.1–AC8.6 and AC11.1–AC11.3 hold.
- Changing a budget on the 15th changes the current month only; earlier months keep their old budget.
- A category at exactly 80 % shows Warning; at exactly 100 %, Over. *(Superseded 2026-12-21 by [FIN-02](FIN_02_BUDGET_STATUS_PLAN.md): exactly 100 % is now "At limit" — paid to the limit, not an overrun; only a spend above the limit is Over.)*

**Tests required.** Budget change mid-month keeps history · archived categories excluded · thresholds at 79.99 %, 80 %, 99.99 %, 100 %, 100.01 % · goal progress and required monthly saving · entries never create transactions.

**Verify manually**
- [ ] Set a budget equal to this month's spend on a category: it shows Over. *(Superseded by FIN-02: it shows At limit.)*
- [ ] Set one to 80 % of spend: Warning, and a warning card appears on the dashboard.
- [ ] Create a goal with a target date: the required monthly saving is shown and updates after adding funds.

**What to learn.** Time-scoped settings (`effective_from`) · threshold testing at the boundaries.

---

## Phase 7 — Net worth

**Goal.** Accounts and dated balance snapshots, with a net-worth chart over time.
**Branch.** `phase/7-net-worth`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 7.1 | `net_worth_accounts`, `net_worth_snapshots` schema and migration; service (accounts CRUD and archive, `upsertSnapshots(date, balances)`, current balances, monthly as-of series in SQL); contracts; server functions | BE | first |
| 7.2 | Net worth page: accounts with balances, "Update balances" form for a date, chart (assets, liabilities, net), history table, account dialog | FE | after 7.1 |
| 7.3 | Tests and code review | TE, CR | last |

**Acceptance criteria**
- AC10.1–AC10.6 hold. Saving today's balances twice leaves one snapshot per account for today.
- ₹3,00,00,000.00 is stored and displayed exactly.

**Tests required.** Snapshot upsert per `(account, date)` · as-of series when an account is added later · crore-scale exactness · negative liabilities · archived accounts excluded from the current total but present in history · ownership.

**Verify manually**
- [ ] Add a bank account (asset) and a loan (liability); enter balances: net worth = assets + signed liabilities.
- [ ] Enter balances for the first of each of the past three months: the chart shows four points.
- [ ] Enter a property valued at ₹3,00,00,000: displayed exactly, in Indian grouping.

**What to learn.** As-of joins (latest value on or before a date) · `bigint` in PostgreSQL and JavaScript · modelling history.

---

## Phase 8 — Power features

**Goal.** The extras that make the app pleasant to live with: full search, CSV export, what-if simulator, health score, history UI.
**Branch.** `phase/8-power-features`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 8.1 | Full search and filter: text (case-insensitive, wildcards escaped), date range, categories, tags, amount range, recurring-only; filter bar in the URL | BE, FE | first |
| 8.2 | CSV export server route `GET /api/export/transactions.csv` (session required, UTF-8 BOM, CRLF, formula-injection neutralised) | BE | ⏩ 8.1 |
| 8.3 | What-if simulator: pure `features/simulator/logic.ts` written test-first, then the UI | FE, TE | ⏩ 8.2 |
| 8.4 | Health score: pure `features/health-score/score.ts` written test-first, then the UI on the insights page | FE, TE | after 8.3 |
| 8.5 | Edit-history UI and Trash for rules, budgets, goals and accounts; Settings completion (change password, sign out everywhere, currency note) | FE | ⏩ 8.3 |
| 8.6 | Tests and code review | TE, CR | last |

**Acceptance criteria**
- AC12.1–AC12.3, AC13.1–AC13.4, AC14.1–AC14.3, AC15.1–AC15.3, AC16.1–AC16.3 and AC17.3 hold.
- The exported CSV opens in Excel and Google Sheets with correct rupee amounts and Indian text intact.
- The simulator gives identical output for identical input, and its yearly table sums to the corpus.

**Tests required.** Search escaping and pagination · CSV header, row shape, BOM, formula neutralisation, exact amounts · simulator: zero return, known annuity case, inflation adjustment, step-up · score: each component at its boundaries and with missing data.

**Verify manually**
- [ ] Search "swiggy" with a date range and a tag: results match; the URL can be shared and reopened.
- [ ] Export a month and open the file in a spreadsheet.
- [ ] Simulator: ₹10,000 a month for 10 years at 12 % shows the expected corpus with a table and chart.
- [ ] Health score page shows all five components with their inputs.

**What to learn.** Compound interest with integer arithmetic · CSV (RFC 4180) and formula injection · making a score transparent.

---

## Phase 9 — Hardening and deployment 🔒

**Goal.** The app is safe to use with real money data and can be deployed by following a document.
**Branch.** `phase/9-hardening`

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 9.1 | Full security audit against the checklist below; fixes | SEC, BE, FE | first |
| 9.2 | Error-handling audit: every server-function error path has a friendly message; 404 and 500 pages; offline and failure states | FE, BE | ⏩ 9.1 |
| 9.3 | Performance: `EXPLAIN ANALYZE` on the main read models with 5,000 seeded transactions; add missing indexes through a migration; lazy-load charts; check the bundle | BE | ⏩ 9.2 |
| 9.4 | Accessibility audit: axe in Playwright, keyboard-only walkthrough of the three main flows, contrast, chart alternatives | FE | ⏩ 9.3 |
| 9.5 | Logging and redaction review; backup and restore runbook (`pg_dump` / `pg_restore`) tested once | BE | ⏩ 9.4 |
| 9.6 | Deployment guide: provider ADR, Dockerfile, env checklist, migrations in the release step, cron setup, mailer provider and sending domain | BE | after 9.5 |
| 9.7 | README verified from a clean clone (timed); docs and the root `AGENTS.md` synced; backlog triage | DOCS | last |
| 9.8 | Full regression: `pnpm check`, `pnpm test`, `pnpm test:e2e` | TE | last |

**Acceptance criteria**
- The security checklist has no open high or medium findings.
- Dashboard read models execute in under 500 ms with 5,000 transactions (measured, recorded in the phase summary).
- No axe violations on the main pages; every flow is usable with the keyboard alone.
- A clean clone to running app takes under 10 minutes, timed and recorded.
- A backup taken with the runbook restores successfully into a fresh database.

**Security checklist (9.1)**
- [ ] Every server function and server route that reads or writes private data requires a session.
- [ ] Two-user isolation tests exist and pass for every resource.
- [ ] All inputs validated server-side; ownership of referenced ids re-checked in services.
- [ ] CSRF middleware active on server functions; auth endpoints check origins; cookies are httpOnly, Secure, SameSite.
- [ ] Rate limiting on auth endpoints enabled in production; proxy IP header configured.
- [ ] Security headers present; CSP allows only what the app needs; authenticated responses are `no-store`.
- [ ] No secrets in the repository, logs or client bundle; `.env` ignored.
- [ ] No amounts, notes or emails in logs.
- [ ] Dependencies audited (`pnpm audit`); no known high or critical advisories.
- [ ] CSV export neutralises formula injection; search escapes wildcards.

**Verify manually**
- [ ] Follow the deployment guide on the chosen provider and use the app over HTTPS on a phone.
- [ ] Restore the backup into a fresh database and log in to it.

**What to learn.** Security headers and CSP · reading query plans with `EXPLAIN` · deploying with migrations and backups.

---

## Risks and mitigations

| # | Risk | Impact | Mitigation | Where |
| --- | --- | --- | --- | --- |
| 1 | Recurring dates on the 29th–31st, leap days, daylight-saving zones | Wrong or missing transactions | Native `Temporal` with `constrain`; table-driven tests; "today" computed once on the server | 4.1, 4.7 |
| 2 | Duplicate generation when two requests race | Wrong totals | Unique `(rule_id, due_date)`; ledger-first insert in one transaction; concurrency test | 4.3, 4.7 |
| 3 | Time-zone off-by-one (UTC versus Asia/Kolkata) | Transactions on the wrong day | Dates stored as ISO strings; `now` injected in tests; boundary tests | 3.2 |
| 4 | Float rounding of money | Wrong totals | Integer paise; string parsing; one formatter; `Number.isSafeInteger` checks | 3.2 |
| 5 | An unprotected server function or an IDOR | Data leak | mandatory `sessionMiddleware` on protected chains (schema-guard check), lint allowlist, composite foreign keys, two-user tests, security audits | 1.5, 1.9, 9.1 |
| 6 | CSRF on mutations | Unwanted writes | `createCsrfMiddleware`, Better Auth origin checks, SameSite cookies | 0.6, 1.2 |
| 7 | User enumeration or brute force | Account attack | Enumeration-safe sign-up and reset; rate limiting configured explicitly (the library's stricter rules are examples, not defaults) | 1.2, 1.7 |
| 8 | Experimental test-runner support in Start | Flaky or broken tests | Services free of framework imports; plain Vitest projects; end-to-end over HTTP | 0.5, ADR-0013 |
| 9 | Toolchain drift (TypeScript 7, Drizzle v1, Start minors) | Broken build | Exact pins; upgrades as explicit tasks | ADR-0012 |
| 10 | Docs show a different API than the installed version | Wasted time | Verify against installed types; typecheck gate | all phases |
| 11 | Destructive migration | Data loss | Generated SQL reviewed before applying; applied migrations never edited; owner approval required | all phases |
| 12 | Hydration mismatch in formatted dates and amounts, charts | Console errors, flicker | Deterministic formatter; `ClientOnly` charts | 3.2, 5.4 |
| 13 | Scope creep | Late or bloated delivery | Backlog file; stop-and-ask list | all phases |
| 14 | Two agents edit the same files | Lost work | Disjoint file sets, orchestrator is the only committer | `docs/AGENTS.md` |
| 15 | Verification links land in spam in production | Users cannot verify | Real provider and sending domain set up in Phase 9; checklist | 9.6 |
| 16 | Deleting a category orphans transactions | Broken history | `on delete restrict`; reassignment flow; archive instead | 3.3 |
| 17 | Aggregates slow down as data grows | Slow dashboard | SQL aggregation, indexes, pagination; `EXPLAIN` review | 5.5, 9.3 |
| 18 | Secrets leak through logs or the client bundle | Compromised app | Env validated at startup; server-only modules; logging rules; audit | 9.1 |
| 19 | `bigint` values cannot be serialised as JSON | Broken responses | Amounts are `number` in TypeScript; JS `bigint` is never used | ADR-0005 |

## Progress

| Phase | Status | Branch merged | Summary added |
| --- | --- | --- | --- |
| 0 Foundations | ☑ | ☑ | ☑ |
| 1 Auth and authorization | ☑ | ☑ | ☑ |
| 2 Categories | ☑ | ☑ | ☑ |
| 3 Transactions and quick-add | ☑ | ☑ | ☑ |
| 4 Recurring engine and upcoming bills | ☑ | ☑ | ☑ |
| 5 Dashboard and insights | ☑ | ☑ | ☑ |
| 6 Budgets and goals | ☑ | ☑ | ☑ |
| 7 Net worth | ☑ | ☑ | ☑ |
| 8 Power features | ☑ | ☑ | ☑ |
| 9 Hardening and deployment | ☐ | ☐ | ☐ |

> **Owner decision (2026-12-15):** the application is functionally complete for local use with
> Phases 0–7. Phases 8 (power features) and 9 (hardening and deployment) are deferred — the owner
> wants a locally runnable app, not a deployment. The deferred work stays specified above and in
> the backlog for whenever it is wanted.
>
> **Update (2026-12-16):** the owner asked to continue with the next phase, un-deferring Phase 8 —
> it was built and merged the same week (summary below). **Phase 9 (hardening and deployment)
> remains deferred**, with its release gates (#26, #35) still open in the backlog.

## Phase summaries

Append after each phase, in this format:

```text
### Phase N — <title> (<date>)
- Built: …
- Key decisions: …
- Verify manually: …
- What to learn: …
- Open risks / follow-ups: …
```

### Phase 0 — Foundations (2026-12-11)
- Built: pinned toolchain (Node 26, TS ~6.0.3, exact deps per ADR-0012); TanStack Start scaffold; Postgres 18 via Compose (dev + test DBs); Drizzle migrate tooling; Zod-validated env with fail-fast; security middleware (headers, CSP, CSRF on server fns, request ids, AppError mapping); publicFn/protectedFn stubs; /api/health; two custom daisyUI themes with no-flash light/dark/system toggle; AppShell (sidebar md+, bottom tabs at 375 px); shared primitives; three-project Vitest harness with schema-per-process isolation and a non-test-DB guard; Playwright e2e on :3100; ESLint import boundaries incl. the createServerFn ban; lefthook (pre-commit lint-staged + typecheck, pre-push tests); CI workflow; README quick start.
- Key decisions: scaffold pins kept (nitro 3 beta, react-start 1.170.1 + react-router 1.171.0); themes named expense-light/expense-dark carried by data-theme; AppShell as pathless _app layout (rename to _authed in Phase 1); HTTP tests drive a real build + preview, not a mocked runner; boundary rules implemented as one inline resolving rule (no new deps); drizzle journal + snapshots committed.
- Verify manually: fresh clone → pnpm install → docker compose up -d → cp .env.example .env → pnpm dev serves the themed shell (timed, target < 10 min); theme reload without flash; 375 px bottom tabs; curl security headers and {"status":"ok"} health; DATABASE_URL removal fails fast naming the variable.
- What to learn: Vite environments (client vs server bundles), ESLint flat config with specifier-resolving boundary rules, Docker Compose healthchecks, pnpm save-exact pinning.
- Open risks / follow-ups: BACKLOG #23 — serverFn registry empty in the nitro production build (Phase 1.1 blocker); #24 — publicFn/protectedFn must become literal createServerFn chains (Phase 1.1 redesign, ADR check); #25 — test-helper pool lacks INT8 parser (first money column); CI unexercised until the first GitHub push; nitro/vite upgrades deliberate.

### Phase 1 — Auth and authorization (2026-12-11)
- Built: Database-backed sessions, email sign-up and verification, login/logout, password reset, Google and sign-up flags, scoped category access with 18 default categories per account, and the auth UI.
- Key decisions: Use literal Start chains with shared session middleware; service tests substitute the database connection while running real queries and constraints.
- Verify manually: Run the [README quick start](../README.md), sign up, open the verification link printed by the dev server, and sign in. `pnpm check`, `pnpm test` (64 tests), and `pnpm test:e2e` (3 tests) passed.
- What to learn: Database-backed cookie sessions, enumeration-safe responses, and two-user database isolation tests.
- Open risks / follow-ups: The Nitro resolver issue (#23) still blocks verifying the protected-function 401 over HTTP in production previews; auth routes work. The security audit found no high issues; trusted client-IP configuration and the production mail provider remain release gates (#26). Google OAuth was not exercised with live credentials.

### Phase 2 — Categories (2026-12-11)
- Built: Full category management — create, edit, archive, restore, delete, and reorder — at Settings → Categories, with per-user scoping enforced in the service, adapter, and database.
- Key decisions: Server validates appearance choices against a shared allowlist, and edits submit only changed fields so stale tabs can't overwrite each other. Reorder sends both the desired and expected orders, and a 409 asks the user to refresh on conflict. Server functions and middleware now throw mapped JSON Responses so HTTP statuses survive Start's error pipeline; the production-preview fixture became the real browser-used create function.
- Verify manually: `pnpm check`, `pnpm test` (123 tests), and `pnpm test:e2e` (4 journeys) passed. Add "Kids" as an expense, then "kids" again — the duplicate is rejected; rename a default category and confirm it appears in the picker; archive and restore a category.
- What to learn: Case-insensitive uniqueness via database indexes, per-user advisory locks for ordered writes, and optimistic concurrency with expected-state checks.
- Open risks / follow-ups: Reference-count guards for delete and archive stay at zero until transactions (Phase 3), recurring rules (Phase 4), and budgets (Phase 6) land. Reorder conflict messages rely on the client refreshing; sessions that never refresh keep failing until they do.

### Phase 3 — Transactions and quick-add (2026-12-11)
- Built: money/date foundations (integer-paise parse/format, Temporal day arithmetic, test-first); transactions/tags/revisions schema + migration; the full transactions service (create, edit, soft delete, restore, purge, keyset-paginated lists with month/kind/category/tag/text filters, revision history); real category delete-guard counts and atomic reassignment; `pnpm db:seed` demo data; the transactions UI (URL-driven month/kind filters, day groups with net totals, create/edit dialog, detail + history, Trash, quick-add via `n` and mobile FAB).
- Key decisions: amounts are raw strings on the wire and paise `number` after the one authoritative parse; server-function validators validate without transforming and return the raw input (Start unwraps `{success,data}` results — a validator returning the SafeParseResult double-parses and rejects transformed fields); reassignment writes one revision per moved row in the same transaction (ADR-0015); the dialog submits only changed fields and the server enforces the palette/icon allowlist (carried from Phase 2's review).
- Verify manually: `pnpm check`, `pnpm test` (250 tests) and `pnpm test:e2e` (5 journeys incl. quick-add → edit → trash → restore) all green. `pnpm db:seed --email=…` loads six months (~420 rows) in under a second; re-run refuses without `--force`.
- What to learn: keyset (cursor) pagination, per-user advisory locks, why money must never be a float, revision-log patterns, and validator contracts in TanStack Start (Standard-Schema result unwrapping).
- Open risks / follow-ups: the violet brand palette (vaibhavverma.dev) was adopted owner-side in this phase — recorded here for traceability; recurring_rule_id/occurrence_id are nullable columns without FKs until Phase 4 wires them; `routeToday`'s client fallback must be removed when `time_zone` becomes user-settable (Phase 4 task 4.6, ADR-0006 note); dev-mode signup hydration issue tracked as BACKLOG #27; trusted client-IP + production mailer remain Phase 9 gates (#26).

### Phase 4 — Recurring engine and upcoming bills (2026-12-12)
- Built: pure schedule engine (occurrencesBetween / nextOccurrence / dueDatesForRule, Temporal month-end clamping, 35 TDD unit tests); `recurring_rules` + `recurring_occurrences` ledger with unique (rule_id, due_date) idempotency key and composite RESTRICT FKs; per-rule-transaction materialiser with failure isolation and the day stamp — now cleared on rule create/resume/schedule-edit so "starts today posts on the next request" holds; freshness hook in sessionMiddleware; `POST /api/cron/recurring` (secret ≥32 chars, constant-time compare, 404 unset / 401 wrong) + `pnpm recurring:run`; rules service (CRUD, pause/resume/cancel terminal, no-backfill semantics, AC5.10 delete refusal, rule revisions); AC2.4 category guards fully wired; 30-day upcoming projection + calendarMonth/calendarDay read models (ledger-truth dedupe, per-currency totals); calendar redesign (real month grid with day totals, day sheet, posts-today marker); DatePicker (react-day-picker in a floating-ui popover, ISO boundary); per-user date_format end-to-end; shared Modal primitive (header/body/footer, body-only scroll, closeOnBackdrop); UX fixes from owner testing (filter-aware empty state with kind preselect, user-menu cleanup, categories back link, field-message transitions).
- Key decisions: ledger-first idempotency per ADR-0007 (purge clears the link, the ledger row survives and never regenerates); shared enum tuples drive pgEnum + Zod + engine with type-equality tests; owner lifted the dependency freeze — packages preferred (focus-trap-react, date-fns, react-day-picker; core-stack swaps still owner-gated, ADR-0012 amended); dates.ts internals moved to date-fns with component-wise Date construction only (20k-sample equivalence proof) while todayIn and the engine core stay Temporal (ADR-0006 amended); the ledger is the truth for projections — a posted occurrence counts once, trash never resurrects (ADR-0016); TanStack Form `canSubmitWhenInvalid` fixes a stale-blur-validation submit race found by e2e.
- Verify manually: `pnpm check` (389), `pnpm test` (452 incl. 63 client), `pnpm test:e2e` (7 journeys) all green at merge; security audit #2 approved (one medium fixed: CRON_SECRET min length) and full code review clean after one must-fix and two should-fixes; the owner drove the UI live across several feedback rounds (picker popover, calendar grid). Owner checklist remains: rule on the 31st shows 28 Feb/31 Mar in upcoming; pause/resume without backfill; `pnpm recurring:run` twice prints "0 created" the second time; seeded six months at 375 px.
- What to learn: idempotency keys and the ledger pattern; per-rule transaction boundaries with advisory locks; failure isolation vs the day stamp; constraint-backed invariants (schema-guard); floating-ui anchoring inside dialog overflow; react-day-picker theming; why `parseISO('YYYY-MM-DD')` is a UTC-midnight trap.
- Open risks / follow-ups: cron 401s have no rate limit (accepted — high-entropy secret mandated; revisit in Phase 9 rate-limiting); console mailer stays dev-only (Phase 9 re-verify); vitest optimizeDeps exclude is upstream start-server-core skew debt (#32); date-format settles post-hydration until route loaders supply it (#31); list/day-entry caps (500/200) truncate silently (#34); CI workflow still unexercised until the next GitHub push; engine core stays Temporal — date-fns migration optional post-phase.


### Phase 5 — Dashboard and insights (2026-12-14)
- Built: SQL read models (monthly KPIs per currency, 12-month series, spending by category top-8+Other, fixed-vs-variable via `is_fixed` OR recurring-generated, MoM deltas) — five owned aggregates plus a pure assembler; four insight rules written test-first with thresholds in one file (category spike ≥20 % and ≥₹500, unusually large transaction z > 3 with ≥ 5 priors, fastest-growing 3-month slope, savings-rate drop) and a pure runner (fixed order, 12-card cap); the dashboard route — URL-driven month, per-currency KPI cards with delta badges, four Recharts views in a `ClientOnly` boundary each with an sr-only text table, insight cards with "Why am I seeing this?" and deep links into a pre-filtered transactions list (`?categoryId=`), upcoming-bills widget, skeletons and empty states; theme-aware chart palette (daisyUI vars via `getComputedStyle` + `data-theme` observer); transaction mutations now invalidate insights, upcoming and calendar through light query-key modules.
- Key decisions: aggregates in SQL only (`SUM()::bigint`); fixed-vs-variable computed in SQL; integer-exact threshold legs (Δ×5 ≥ previous, bps-rounded savings rate) so float rounding can never flip a boundary; insight thresholds are INR-denominated minor units — a documented simplification while the service is single-currency (#36); card ids embed subject and currency so multi-currency cards stay unique; the budget-warning rule's interface is ready and lands with Phase 6 budgets; the subscription-audit rule moves to Phase 8's health-score subscription-load work (#39); query keys split from query factories (`client/keys.ts`) so cross-feature invalidation never pulls the server-function graph into a client bundle — the root cause of the `react/jsx-runtime` client-suite breakage found in this phase.
- Verify manually: `pnpm db:seed`, open the dashboard — KPIs match a manual sum of the month's transactions; step months and use "Today"; add one unusually large expense → a large-transaction card appears with a working pre-filtered link; toggle light/dark over every chart; 375 px fits without horizontal scroll. Evidence at merge: `pnpm check` (typecheck + lint + 502 unit/server), `pnpm test` (577 incl. 75 client) and `pnpm test:e2e` (8 journeys) all green; `EXPLAIN (ANALYZE, BUFFERS)` recorded on a 6,300-row, 10-user fixture — all five statements Bitmap-Index-Scan `transactions_user_date_idx` with full `(user_id, date)` conditions, execution 0.018–0.211 ms; dashboard wall-clock well under the 500 ms budget; code review approved after one must-fix (category aggregate grouped by the fixed flag → duplicate slices/cards), two should-fixes and nits (incl. currency-in-spike-ids).
- What to learn: read models versus CRUD models (one grouped query feeding four views); SQL `stddev`/`avg` aggregates feeding a z-score rule; pure rules over a shaped read model; accessible charts (sr-only tables outside the hydration boundary); why SVG attributes cannot carry CSS `var()` and what that costs theming; key-builder/factory separation for safe cross-feature invalidation.
- Open risks / follow-ups: anonymous direct visits to `/transactions` and `/calendar` return 500 in the production preview (pre-existing; loaders call protected functions before any redirect — #37, fold into 9.2); INR-only insight thresholds (#36); the deep-linked category filter has no visible chip (#38); `MONTH_EXPENSES_CAP` truncation path untested (#40); CI still unexercised until the next GitHub push; EXPLAIN was recorded at ~6.3k rows — 9.3 re-measures at full seed scale.

### Phase 6 — Budgets and goals (2026-12-15)
- Built: `budgets` with per-month `effective_from` rows (unique (user, category, effective_from), composite RESTRICT FKs) and the AC2.4 category guards now counting real budget rows; the budgets service (`setBudget` upsert refusing months before the user's current one, `removeBudget` as soft-archive with restore-on-reset, `listForMonth` returning per-currency spent/status plus the unbudgeted list); `savings_goals` + signed `goal_entries` (entries NEVER create transactions — asserted at the row level), terminal achieve, idempotent archive, required-monthly-saving integer ceil (null when the target date is today/past or absent); the budget-warning insight card completing AC7.5 — thresholds imported from the budgets feature's single implementation; the budgets page (URL month state, boundary-styled OK/Warning/Over progress, one-click unbudgeted set), the goals page (progress, required saving, add/withdraw), the dashboard budget strip + goals widget; `db:seed` demo budgets in all three states (one at exactly 80 %) and goals (on-track, behind, achieved); light client-keys modules so cross-feature invalidation never imports a server graph (transactions now invalidate insights, budgets, goals, upcoming, calendar — Architecture §9 complete).
- Key decisions: one value per month via `effective_from` rows (a mid-month change affects only the current month — AC8.3); integer-exact thresholds (spent×5 vs budget×4) tested at ±1 paise and at exactly 79.99/80/99.99/100 %; ratio ordering uses a transient BigInt comparator — cross products reach ~8e31, past 2^53 — never stored or serialised (ADR-0005 scope noted); budgets are INR-only while the schema is currency-ready (non-INR spend on a budgeted category shows in neither list; unbudgeted non-INR rows appear with their own currency — TE-pinned contract); **real bug found by the e2e journey**: react-day-picker v10's dropdown caption implicitly caps navigation at endOfYear(today) when `endMonth` is unset, so any picker bounded only by `min` (goal target dates) could not navigate forward — the component now passes an explicit ten-year horizon; e2e gained a `globalSetup` that warms a real page (first-navigation route compilation no longer eats journeys) and a 60 s default journey timeout.
- Verify manually: `pnpm db:seed --email=… --force` → Budgets page shows one Over, one Warning (exactly 80 %) and OKs; change a budget mid-month — earlier months keep theirs; remove a budget → the category returns to unbudgeted with a one-click set. Goals: required monthly saving updates after Add funds; achieved blocks edits and entries; entries never appear in transactions. Dashboard: strip and widget match the page read models; a warning card fires at 80 %. Evidence at merge: `pnpm check` green, 720/720 tests (52 files), 10/10 e2e journeys; code review approved after one must-fix (untracked edge suites caught before merge) and five should-fixes (anonymous-visit guards, exact comparator, revision-order determinism, helper dedup, goals-cap comment).
- What to learn: time-scoped settings (`effective_from` + as-of selection vs a rewritten row); integer threshold math and its exact-ordering limits at 2^53; terminal state machines; signed ledger entries; that library defaults (a dropdown caption) can silently shrink a picker's navigation range.
- Open risks / follow-ups: drizzle-kit now emits `"public".`-qualified FK/enum SQL (upstream regression, reproduced on pre-Phase-6 files) — migration 0006 was hand-normalised; normalise each new migration until the tooling is fixed (#41); budgets compare INR spend only (#42); unbudgeted ordering is raw minor units across currencies (cosmetic, in #42); `/transactions` and `/calendar` anonymous 500s remain (#37 — the remedy pattern now exists in dashboard/budgets/goals); the goals list is deliberately unpaginated (recorded deviation); CI still unexercised until the next GitHub push.

### Phase 7 — Net worth (2026-12-15)
- Built: `net_worth_accounts` (asset/liability types, seven kinds, soft archive via `archived_at`) + `net_worth_snapshots` (signed paise balances, unique (user, account, as_of_date) upsert key, composite RESTRICT FKs, migration 0007 hand-normalised per the drizzle-kit #41 regression); service with one-transaction all-or-nothing `upsertSnapshots` (idempotent per account+date — saving today twice leaves one snapshot; corrections write update-diff revisions), current balances via `distinct on`, monthly as-of series through a `generate_series` month axis joined to each account's latest snapshot on or before the month, per-currency totals (net = assets + signed liabilities, negatives legitimate), archived accounts refusing new snapshots, excluded from current totals, retained in history; reads clamp as-of at today so future-dated snapshots never leak; the net-worth page — totals tiles, asset/liability cards with edit/archive, an update-balances form (raw signed strings, per-account skip-if-empty), a per-currency assets/liabilities/net chart (ClientOnly + sr-only tables), history and snapshot tables; date-picker fix extended to UNBOUNDED pickers (v10's dropdown caption caps forward navigation at endOfYear(today) when endMonth is unset — future-dated snapshots were unreachable).
- Key decisions: snapshot currency derived from the account (never input); archived accounts keep their history in the series while dropping out of current totals; `nextSortOrder` reads max+1 INSIDE the advisory-locked write transaction (concurrent creates could duplicate sort order — review finding); MAX_AMOUNT_MINOR (9e15) is unreachable via string input (parseAmount's 13-rupee-digit cap) — the service's range branch is defence-in-depth (pinned, #43); the snapshots list is limit-bounded (100/200) not cursor-paginated and shows future-dated rows by design (#44); net worth is independent of transactions (no cross-feature invalidation).
- Verify manually: add a bank account (asset) and a loan (liability); enter balances → net = assets + signed liabilities; re-save the same date → one snapshot per account, values updated; date the first of the past three months → the chart gains points and the history table shows the as-of values; ₹3,00,00,000 stored and displayed exactly in Indian grouping; archived account vanishes from totals but stays in history. Evidence at merge: pnpm check green, 807/807 tests (58 files), 11/11 e2e journeys (new net-worth journey); code review approved, both should-fixes and all three nits applied.
- What to learn: as-of joins (latest value on or before a date) over a generate_series axis; `distinct on` current-state reads; signed ledger entries vs unsigned amounts; idempotent upsert keys; why library defaults (dropdown caption) can silently cap calendar ranges — twice now.
- Open risks / follow-ups: INR-only service default while the schema is currency-ready (folded into #42); snapshot-future rows visible in the history list by design (#44); the >9e15 service guard is unreachable via the API (#43, defence-in-depth); #37's anonymous-visit remedy pattern now also covers net-worth — `/transactions` and `/calendar` remain.

### Phase 8 — Power features (2026-12-16)
- Built: full search/filter on transactions — `from`/`to` ranges (month XOR, inclusive), raw-string amount bounds, `categoryIds` multi-select folded with the `categoryId` deep-link alias, `q` now matching notes OR tag names OR category name with wildcards escaped via `lib/like.ts`, recurring toggle, a URL-driven filter bar with one-click Clear and dismissible active-filter chips (#38), and an Export CSV link carrying the current filters; `GET /api/export/transactions.csv` — session-required, `no-store`, scoped, hand-rolled RFC 4180 writer (`lib/csv.ts`: BOM, CRLF, quote/comma/newline escaping, `=`/`+`/`-`/`@`/tab neutralisation) with exact paise→decimal via `formatMinorAsDecimal`, list/export sharing one filter parse (`parseListFilters` → `ParsedListFilters`) and one SQL condition builder; the what-if simulator — pure integer-paise month-by-month engine (half-up via quotient/remainder splits, integer bps, step-up at month boundaries, RangeError overflow path) written test-first, `/simulator` page with yearly table, ClientOnly chart + sr-only table and the "illustration, not advice, nothing is saved" copy; the financial health score — pure `score.ts` (weights 40/20/15/10/15, integer bps threshold legs, uniform neutrality = exactly half points, fresh user = exactly 50, monthly-equivalent subscription model over recurring rules per #39) with the formula documented in one file, assembled server-side from the existing insights/budgets/recurring/net-worth read models, rendered as a dashboard radial card with expandable per-component inputs and a How-calculated section generated from the constants; edit history + trash — per-feature `listRevisions` read models, restore paths for soft-deleted rules (active resumes from today, cancelled stays terminal) and archived goals/accounts, purge guards (rules with ledger rows AC5.10, goals with entries AC11.2, accounts with snapshots), a unified Trash merging five sources with type badges, guarded Restore/Delete-forever and transactions-only Empty trash, a shared HistoryPanel/HistoryDialog wired into rule/budget/goal/account cards; Settings completion — change password and sign-out-everywhere via authClient, INR currency note; owner-feedback fixes: net worth corrected to assets − liabilities (AC10.3, liabilities entered as positive "what you owe", signed balances meaningful, regressions in totals AND series), archive colour semantics (red = goals Achieve-pair + net-worth accounts per owner, neutral budgets; red reserved for irreversible), single create trigger per page (budgets precedent — killed the visual.spec strict-mode flake), health-score invalidator moved to `keys.ts` (Phase-5 keys/factory split, dropping five RPC couplings and ten test mocks).
- Key decisions: hand-rolled CSV writer (backlog #28 explicitly sanctions it for the fixed column set — no dependency); `month` XOR `from`/`to` with one-sided ranges allowed, all bounds inclusive; export params = list URL params minus cursor/pageSize, array params repeatable; Empty trash scoped to transactions (the only unlimited-purge entity — recorded decision; other types purge per-row behind guards); simulator interest credited before the contribution (ordinary annuity, matches the closed form within 1 paise over 120 months); savings rate on window aggregates (income-weighted) not mean-of-rates, keeping every threshold leg an exact integer cross-multiply; no schema changes and no migrations — the whole phase is code-only; trash deletion days render via `formatTimestamp` in the user's zone (a UTC-`.slice(0,10)` bug caught by review).
- Verify manually: search "swiggy" with a date range + tag → chips show, URL shares/reopens; export a month → opens in Excel/Sheets, amounts exact (`1234.50`), Indian text intact, `=cmd` cells neutralised; simulator defaults (₹10,000/mo, 10y, 12 %) → ≈ ₹23,00,390 with a yearly table summing to the corpus; health score shows five components with inputs, fresh user exactly 50 with every component explained; trash restores/purges across the five types, Empty trash empties transactions only; change password + sign out everywhere work. Evidence at merge: `pnpm check` green, 1042/1042 tests (71 files incl. 157 client), 11/11 e2e journeys (visual.spec passed twice on the former flake path); code review **approved** after one should-fix (trash UTC-day bug — fixed with a near-midnight zone test) and three nits (all fixed); EXPLAIN confirmed the range path on `transactions_user_date_idx`, no new index needed.
- What to learn: RFC 4180 and formula-injection neutralisation; compound interest in integer paise (why half-up rounding rules must be pinned in tests); transparent scoring (constants in one file, UI generated from them); zone-safe instant→day rendering (never slice an ISO instant — ADR-0006 again); keys/factory separation paying off in cross-feature invalidation; `parseListFilters` as the single authoritative parse for two surfaces (list + export).
- Open risks / follow-ups: health-score components and insight thresholds stay INR-denominated (#36/#42); **Current liability convention**: negative balances reduce net worth and positive balances increase it. Review positive balances entered as debt under Phase 8 guidance; papaparse remains an option if the CSV column set grows (#28); session-list UI still deferred beyond sign-out-everywhere (#15); `/transactions` + `/calendar` anonymous 500s remain (#37); CI still unexercised until the next GitHub push; two 'Close dialog' buttons inside dialogs (pre-existing test ergonomics).

## Post-Phase 8 MVP trial — Repeat recent

Extend quick-add with up to three recent manual transaction shortcuts from the user's loaded history ([backlog #46](BACKLOG.md)).
Use today's existing server-provided date and copy the amount, category, notes and tags into a new editable draft.
Require explicit submission and leave the source unchanged. Verify this in the transaction dialog browser tests.
Phase 9 stays deferred.

### Quick-add and sign-in follow-up

- Remember the last successfully added category per account and transaction type in the current browser tab. Ignore archived categories.
- Offer Today and Yesterday and an eight-second Undo through the existing Trash workflow.
- Show posted INR spending for today and the inclusive seven-day window on Transactions. Exclude deleted rows, income and future dates.
- Guard direct page requests and client navigation. Verify protected deep links, immediate sign-in after sign-out and token callbacks.
- Refresh the authentication screens, navigation, savings card and transaction rows in both themes.
