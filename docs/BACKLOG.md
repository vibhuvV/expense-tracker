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
| 23 | TanStack Start server-function registry is empty in the nitro production build (`#tanstack-start-server-fn-resolver` virtual module absent — nitro 3.0.260610-beta × Start 1.170.x); same-origin serverFn calls fail in built previews while middleware (CSRF/headers/health) and server routes work. **Root cause (verified in node_modules):** Start applies the resolver virtual module only to the vite environment named `ssr` (`@tanstack/start-plugin-core/.../plugin.js:100-102,309-329`), while nitro names its server environment `nitro`; dev resolves per request and is unaffected. Auth **server routes** (`/api/auth/*`) are not server functions — unaffected. **Resolution attempts (2026-12-11):** config fix impossible (the environment-name options are internal to the plugin, not exposed by `tanstackStart()`); nitro 3.0.261103-rc tried with owner approval — did NOT fix (the RC ships an empty manifest registry; `start-plugin-core` moved 1.170→1.173.1) and was reverted; `@tanstack/react-start` 1.170.1 is already the latest published. **Decision:** keep the beta pin; treat as a known upstream limitation; revisit when Start/nitro ship a fix (deliberate upgrade). Interim: serverFn wire errors surface as 200 + `x-tss-raw: thrown` — tests must assert the JSON body, not just the status; serverFn-based E2E flows (Phase 3+) run against the dev server until fixed; the pinned-id CSRF fixture `src/routes/api/selftest.ts` STAYS as the permanent wire-level CSRF probe (real function ids are compiler-hashed and unstable for tests) | Upstream framework fix | Phase 3+ |
| 24 | ~~`createServerFn` is transformed only when called as a literal chain, so wrapper factories cannot wrap it~~ **Resolved by decision in task 1.1**: `features/*/server/functions.ts` write literal chains and attach the shared `sessionMiddleware`; `src/server/server-fn.ts` exports `sessionMiddleware` (401 + scope + freshness + no-store) and a `runProtected(requestId, fn)` helper called inside handler bodies. Verified: the compiler throws unless `createServerFn` is assigned to a simple identifier (`handleCreateServerFn.js:115-120`); middleware `.server()` is stripped client-side, so no handler code leaks | Implementation lands in tasks 1.2 and 1.5 (Phase 0 `publicFn`/`protectedFn` stubs removed); pattern documented in Architecture §7 and ADR-0004/0009 | Phase 1.2/1.5 |
| 25 | ~~`tests/helpers/db.ts` lacks the INT8→number parser~~ **Required by the ADR-0013 amendment, task 1.7, not deferred**: because server tests mock `src/db/client.ts`, its parser never loads — `tests/helpers/db.ts` must install the same INT8→number parser itself and export `testDb = drizzle(pool, { schema })` as the substitution target | No longer deferrable: the connection-substitution seam lands in Phase 1 | Phase 1.7 |
| 26 | **Release gates from security audit #1:** configure a trusted client-IP source for auth rate limiting and add regression coverage; wire a production mail provider. Phase 1 now sets `no-store` on page and auth responses, verifies the headers over HTTP, and prevents the console mailer from logging links in production mode. | Deployment hardening | Phase 9.1 |
