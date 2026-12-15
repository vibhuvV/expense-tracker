# Backlog

Ideas that are worth keeping but are **not** in iteration 1. Nothing here gets built without first being added to
`docs/IMPLEMENTATION_PLAN.md` and approved. Add new ideas here instead of expanding the current phase.

| # | Idea | Why it is deferred | Depends on |
| --- | --- | --- | --- |
| 1 | Link transactions to net-worth accounts and derive balances | Iteration 1 uses manual snapshots | Phase 7 data model |
| 2 | CSV import, then bank integrations | No external integrations in iteration 1 | 1 |
| 3 | Multi-currency: FX-rates table, per-currency minor units, conversion in read models | Schema is ready (`amount_minor` + `currency`); UI is INR only | — |
| 4 | Shared and household accounts (membership, owner set in `Scope`) | Single user in iteration 1 | — |
| 5 | Review queue for generated bills (confirm, edit or skip before posting) | Spec requires automatic posting; needs a `skipped` status on the ledger | Phase 4 |
| 6 | "Backfill from date" action for recurring rules | Automatic backfill is deliberately off (assumption A5) | Phase 4 |
| 7 | Per-rule month-end policy (clamp versus skip) and "every N" interval | Clamp covers the known cases; interval needs UI and tests | Phase 4 |
| 8 | Treat investment categories as savings (toggle for savings rate and health score) | Spec counts them as spending (assumption A7) | Phase 5 |
| 9 | Bill reminders by email or push, from the upcoming projection | No notifications in iteration 1 | Phases 4 and 9 |
| 10 | Yearly budgets and budget rollover | Monthly budgets only | Phase 6 |
| 11 | PostgreSQL row-level security as defence in depth | Application-layer ownership is enforced and tested; RLS can be added without changing queries | — |
| 12 | Upgrades: Drizzle v1 when it becomes `latest`; TypeScript 7 when typescript-eslint supports it; an automated update bot afterwards | Pinned on purpose (ADR-0012) | — |
| 13 | Production email provider and sending domain (with its own ADR) | Chosen at deployment | Phase 9 |
| 14 | `pg_trgm` index for note search | Plain `ilike` is enough for thousands of rows | Phase 9 measurements |
| 15 | Session management UI (list and revoke sessions) | Sign-out-everywhere covers the main need | Phase 8 |
| 16 | Attachments, receipts and OCR | Out of scope | 2 |
| 17 | Installable app with offline quick-add | Out of scope | — |
| 18 | Automatic purge of trash after N days | Trash is manual in iteration 1 | Phase 3 |
| 19 | Compromised-password check on sign-up (Better Auth "Have I Been Pwned" plugin) | External service | — |
| 20 | Full account export (JSON) and account deletion | Privacy hygiene before sharing the app with anyone else | — |
| 21 | `@tanstack/zod-adapter` declares peer zod ^3 while we pin zod 4 (ADR-0010): verify the adapter under zod 4, or move forms to TanStack Form's native Standard Schema support and drop the adapter | Peer warning today; forms arrive in Phase 3 | Phase 2/3 |
| 22 | Deliberate upgrades of nitro (beta pin from the official template) and vite minors | Template pins kept at scaffold time; upgrades need their own verification | — |
| 23 | The Phase 0/1 server-function fixture was absent from the production registry because nothing in the client build referenced it. Phase 2 replaced it with the browser-used create-category function. Production-preview tests exercise its CSRF rejection and its unauthenticated 401. Function middleware and handlers throw mapped JSON Responses to preserve the HTTP status. | No dependency change needed | Resolved in Phase 2 |
| 24 | ~~`createServerFn` is transformed only when called as a literal chain, so wrapper factories cannot wrap it~~ **Resolved by decision in task 1.1**: `features/*/server/functions.ts` write literal chains and attach the shared `sessionMiddleware`; `src/server/server-fn.ts` exports `sessionMiddleware` (401 + scope + freshness + no-store) and a `runProtected(requestId, fn)` helper called inside handler bodies. Verified: the compiler throws unless `createServerFn` is assigned to a simple identifier (`handleCreateServerFn.js:115-120`); middleware `.server()` is stripped client-side, so no handler code leaks | Implementation lands in tasks 1.2 and 1.5 (Phase 0 `publicFn`/`protectedFn` stubs removed); pattern documented in Architecture §7 and ADR-0004/0009 | Phase 1.2/1.5 |
| 25 | ~~`tests/helpers/db.ts` lacks the INT8→number parser~~ **Required by the ADR-0013 amendment, task 1.7, not deferred**: because server tests mock `src/db/client.ts`, its parser never loads — `tests/helpers/db.ts` must install the same INT8→number parser itself and export `testDb = drizzle(pool, { schema })` as the substitution target | No longer deferrable: the connection-substitution seam lands in Phase 1 | Phase 1.7 |
| 26 | **Release gates from security audit #1:** configure a trusted client-IP source for auth rate limiting and add regression coverage; wire a production mail provider. Phase 1 now sets `no-store` on page and auth responses, verifies the headers over HTTP, and prevents the console mailer from logging links in production mode. | Deployment hardening | Phase 9.1 |
| 27 | `vite dev` hydration breaks the sign-up POST (pre-existing dev-only issue found in Phase 3: the signup request never fires in dev; production preview works). Investigate the SSR/client hydration mismatch on the signup form before relying on dev-mode flows | Developer experience; production previews unaffected | Phase 9.2 |
| 28 | CSV export on a tested writer (`papaparse` or similar) instead of the hand-rolled formatter | The hand-rolled formatter covers iteration 1's fixed column set; a library buys escaping edge-case coverage | Phase 8 (CSV export) |
| 29 | A tag-composer library (multi-select + completer) if the tag input grows beyond suggestion chips | The current input satisfies AC12.1 | — |
| 30 | A URL-state serialization library if filters grow past month / type | Hand-rolled `?month=` and filter params are small today | — |
| 31 | Serve `dateFormat` from route loaders (a profile read function) so the first server-rendered paint already uses the preference | The client hook narrows the session after hydration; loaders would avoid the post-hydration settle | — |
| 32 | Upstream `@tanstack/react-start` / `start-server-core` skew: delete the `client` project's `optimizeDeps.exclude` in `vitest.config.ts` once `start-server-core`'s imports map declares `#tanstack-start-entry`; consider filing an upstream issue | Beta-channel skew, documented in `vitest.config.ts` (verify command in its comment) | upstream release |
| 33 | Deeper client coverage for stacked-dialog focus behaviour (one test today) | `focus-trap-react`'s trap stack handles stacking; more tests optional | — |
| 34 | Calendar list caps (rules 200, day entries 500) truncate silently — surface a "showing the first N" note or paginate if a real calendar outgrows them | Iteration-1 volumes make caps unreachable; noted by the Phase 4 review | when data grows |
| 35 | Rate-limit failed bearer attempts on `POST /api/cron/recurring` (fixed-window per source IP on 401s) | Accepted in security audit #2 — the mandated ≥32-char secret makes online guessing negligible; harden if the route is ever exposed beyond a private network | Phase 9.1 |
| 36 | Insight thresholds are INR-denominated minor units: the ₹500 spike leg and the slope minimum never fire for other currencies. Fine while the service is single-currency; revisit with per-currency thresholds when multi-currency lands (FX note, ADR-0005) | Documented simplification, pinned by tests | multi-currency |
| 37 | Anonymous direct visits to `/transactions` and `/calendar` return 500 in the production preview: route loaders call protected server functions before any redirect (pre-existing since Phase 4). A shared signed-out guard (loader-level or middleware) should turn this into a clean `/login` redirect — same family as #23 | Browser navigation always goes through the `_authed` layout guard, so only direct URL hits are affected | Phase 9.2 |
| 38 | The deep-linked `?categoryId=` transactions pre-filter is invisible: add a dismissible active-filter chip naming the category (it clears on month/kind change today) | Deep links come from insight cards; iteration-1 volumes keep the trap small | Phase 8 (search/filter UI) |
| 39 | Subscription-audit insight card (Architecture §8 initial set): deferred to Phase 8's health-score subscription-load component — same monthly-equivalent cost model over recurring rules | The four AC7.5-feasible rules shipped in Phase 5 | Phase 8 |
| 40 | `MONTH_EXPENSES_CAP=500` truncation (> 500 expense transactions in one month) is untested — add an edge test asserting the cap's behaviour (largest-first, silent truncation flagged by the Phase 5 test engineer) | Iteration-1 volumes make the cap unreachable in practice | when data grows |
| 41 | drizzle-kit regression: it now emits `"public".`-qualified FK/enum SQL even for untouched schema files (reproduced on pre-Phase-6 files), which breaks the schema-per-process test migrations — migration 0006 was hand-normalised to search_path-relative names | Iteration continues; each `db:generate` needs a read-and-normalise pass | next migration / tooling chore |
| 42 | Budgets are INR-only: `listForMonth` compares budget amounts against INR spend, so non-INR spend on a budgeted category appears in neither budgets nor unbudgeted (unbudgeted non-INR rows DO appear, sorted by raw minor units across currencies — cosmetic). Schema is currency-ready; needs the FX/currency decision from ADR-0005's multi-currency note | Documented Phase 6 simplification, pinned by tests | multi-currency |
| 43 | `assertBalance`'s >9e15 branch in the net-worth service is unreachable via the public path — parseAmount caps input at 13 rupee digits (9,999,999,999,999.99). Kept as defence-in-depth; revisit only if the wire contract ever widens | Pinned as contract by the Phase 7 edge suite | — |
| 44 | Net-worth snapshots list shows future-dated rows (the series/current reads clamp at today, the audit list deliberately does not). Hide or badge future rows if that reads oddly in the UI | Design choice recorded in Phase 7 | when wanted |
