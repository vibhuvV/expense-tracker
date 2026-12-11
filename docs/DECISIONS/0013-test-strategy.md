# ADR-0013 · Test strategy: real PostgreSQL, isolated schemas, three Vitest projects

_Status: accepted (2026-12-11); amended same day — connection-substitution seam for server tests (task 1.7)._

## Context
Money, dates and authorization must be proven, not assumed. Several agents may run tests at the same time.

## Decision
Vitest with three projects: `unit` (pure logic, node), `server` (services and repositories against a real PostgreSQL, node), `client` (components in a browser through the Playwright provider). Playwright covers three end-to-end flows. Each test process gets its own PostgreSQL schema through `search_path`.

**Connection substitution (the service ↔ test seam).** Repositories keep binding module-level `db`; services gain no executor parameter. Every `tests/server/**` file that reaches a repository opens with the hoisted idiom:

```ts
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})
```

where `tests/helpers/db.ts` exports `testDb = drizzle(pool, { schema })` over its own pool. **Pitfall (verified against vitest 5.1.2):** do NOT destructure the dynamic import inside the factory (`const { pool, db: testDb } = await import(...)`) — the bindings are read while the helpers module is still mid-evaluation and `db` comes out `undefined`; access the exports as properties after the import, as shown. This substitutes the **connection**, never the query engine: real SQL, real constraints, inside the process schema, so the anti-mock rationale below is untouched. Facts this relies on (verified 2026-12-11): `src/db/client.ts` exports only `pool` and `db` (importers: `features/*/server/repo.ts`, `src/server/auth.ts`); vitest 5.1.2 hoists `vi.mock` above all imports and allows an async factory with a dynamic import; `src/db/schema` imports nothing from `client.ts`, so the helpers export adds no cycle. Because the mocked module never loads, `tests/helpers/db.ts` must itself install the INT8→number parser (backlog #25) and provide both exports. The `server` project runs one fork with `isolate: false`, so module caches persist across files — the idiom is therefore **mandatory in every server test file that transitively imports `src/db/client`** (a file without it can inherit another file's cached real client and write to the dev database, which the harness guard cannot see because it only inspects its own pool), and each such file asserts `current_database()` through the imported `db` in `beforeAll` as a tripwire.

## Why
A real PostgreSQL catches constraint and SQL mistakes that mocks never will. A schema per process removes the main source of flaky collisions between concurrent agents.

## Alternatives rejected
- PGlite in memory: fast, but not the real engine (collation and DDL differences) and another driver to keep in sync.
- Mocking Drizzle (faking the query engine): tests the mock, not the query.
- Executor injection (optional trailing `db` param, extending the `seedUserDefaults(userId, tx?)` pattern): churns every future service signature and every `functions.ts` call site, changing the ADR-0009 appendix contract for tests' sake.
- Env-var handshake (`client.ts` honours test env when `VITEST` is set): import-order fragile — a test importing a service before the helpers silently hits the dev database.
- Mock registration in a project-wide `setupFiles` entry: hides the substitution from the file that depends on it; Vitest docs warn modules already cached before a test file runs are not re-mocked.

## Consequences
- Docker must be running to run tests.
- TanStack Start's test-runner support is experimental, so services import no framework code and run under a plain Vitest project.
- TDD is used for the recurring engine, budgets, insight rules, money and dates.
- Every service test file includes a two-user ownership block (ADR-0004). Service signatures stay `Scope`-first with injected `now` / optional executor for transactional callers only (ADR-0009 appendix); the test seam is the connection, not the signature. With substitution in place, the harness `current_database()` guard actually covers every query services issue — one pool per test process, dev database unreachable through service code.
- Function-level/HTTP tests (Phase 1 onward) must apply the same idiom before importing `functions.ts`, whose middleware chain reaches `src/server/auth.ts` → `src/db/client.ts`.
