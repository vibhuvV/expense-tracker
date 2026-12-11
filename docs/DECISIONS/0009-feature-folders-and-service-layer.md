# ADR-0009 · Feature folders with a service layer

_Status: accepted (2026-12-11)_

## Context
A growing app maintained by several AI sub-agents and by an owner who is learning.

## Decision
`src/features/<name>/` contains `schema.ts` (Zod contracts, shared), `server/` (`functions.ts` → `service.ts` → `repo.ts`, plus `queries.ts` for read models) and `components/`. Routes in `src/routes/` stay thin: loader and composition. Cross-feature use goes through another feature's `service.ts` or exported read-model function, never its `repo.ts`.

## Why
Business rules become testable without React or HTTP, and the boundaries are visible in the file tree, which also gives parallel agents disjoint file sets.

## Alternatives rejected
- Type-based folders (`controllers/`, `models/`, `components/`): unrelated features end up tangled together.
- Logic in route handlers or components: untestable, and the exact place where security checks get forgotten.

## Consequences
- A little boilerplate per feature (four small files).
- Lint rules forbid UI code importing `server/` code except `functions.ts`, and allow `createServerFn` only in `features/*/server/functions.ts` (literal chains) and `src/server/**`.
- `functions.ts` exports only server functions and types, so importing it from the client is safe.

## Appendix — `Scope` / `owned()` and the categories contract (Phase 1, task 1.1)

**`src/db/owned.ts`.** `Scope { userId: string }`. `owned(table, scope)` is the only way a repository touches an
owned table: for `select` / `update` / `delete` it adds `user_id = scope.userId` (ANDed with any other
conditions); for `insert` it injects `user_id: scope.userId` into the values. Composite foreign keys
`(parent_id, user_id)` make cross-user references impossible at the database level, so even an `owned()` join
through a child table can only reach the user's own parents (ADR-0004). No unscoped repository exists in
application code; `Scope` is built only in `sessionMiddleware` and `requireSession`.

**Categories seeds** (`src/features/categories/defaults.ts`, per AC2.1/AC2.7) — 18 rows seeded per user by
`databaseHooks.user.create.after`:

- Expense (13, `sort_order` 1–13): Food & Dining, Groceries, Rent\*, Transport, Utilities\*, Shopping, Health,
  Entertainment, Subscriptions\*, Investments/SIP, Education, Travel, Other.
- Income (5, `sort_order` 1–5): Salary, Freelance, Interest/Dividends, Gifts, Other.
- `is_fixed = true` only for the starred three (Rent, Utilities, Subscriptions).
- `colour`: 6-digit hex string (`/^#[0-9a-f]{6}$/`), distinct across the 18 seeds.
- `icon`: lucide icon **name string** (e.g. `"utensils"`), one per seed, 1–64 chars.
- `is_seed: true`, `is_archived: false` on all seeds; `sort_order` is the seed list position per kind and becomes
  user data on reorder (Phase 2).

**Zod contracts** (`src/features/categories/schema.ts`, `z.infer` for types per ADR-0010):
- `createCategoryInput`: `name` string, trimmed, 1–40 chars (AC2.2); `kind` enum `expense | income`; `colour`
  6-digit hex; `icon` 1–64 chars (aligned with src/features/categories/schema.ts, task 1.9 review); `isFixed` boolean optional, default false.
- `categoryDto`: `id`, `name`, `kind`, `colour`, `icon`, `isFixed`, `isArchived`, `isSeed`, `sortOrder`.
- Uniqueness enforced in the service and by the DB: `unique (user_id, kind, lower(name))` — case-insensitive,
  per kind (AC2.2). `listCategories` / `createCategory` take `Scope` first, per `owned()` above.

**Testing seam (amended 2026-12-11, task 1.7).** Service signatures do not change for tests: `Scope` first,
`now` injected where time matters, and an optional `DbExecutor` parameter only for transactional callers
(e.g. `seedUserDefaults(userId, tx?)` from the auth hook). Server tests bind repositories to the harness
pool through the connection-substitution idiom of ADR-0013 (`vi.mock` of `src/db/client`); production call
sites in `functions.ts` are unchanged.
