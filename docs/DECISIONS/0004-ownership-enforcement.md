# ADR-0004 · Ownership enforced in the data layer and the database

_Status: accepted (2026-12-11)_

## Context
Every row belongs to a user. The UI must never be the only thing between user A and user B's financial data.

## Decision
Three layers. (1) Data access only through repositories built from a `Scope { userId }`; every statement goes through `owned(table, scope)`, which adds `user_id`. (2) Every owned table has `user_id not null` and `unique (id, user_id)`; child rows use composite foreign keys `(parent_id, user_id)`, so a row cannot reference another user's category, rule or goal. (3) Every protected server function is a literal `createServerFn` chain in `features/*/server/functions.ts` that attaches the shared `sessionMiddleware` from `src/server/server-fn.ts` — which throws 401 without a session and injects `context.scope`; lint confines `createServerFn` to `functions.ts` files and `src/server/**`.

## Why
The invariant lives in one place and is backed by the database, rather than depending on someone remembering to add a `where` clause.

## Alternatives rejected
- PostgreSQL row-level security: the strongest isolation, but it needs a session variable per transaction and complicates tests. Kept as defence-in-depth for later; the schema already carries `user_id` everywhere.
- Checking ownership in route handlers or components: easy to forget, and the first thing an attacker bypasses.

## Consequences
- Slight schema ceremony (`user_id` on every table).
- Every service has a two-user isolation test, and a schema-guard test fails the build when a table lacks the ownership columns, unique constraint or composite foreign keys.
- A `beforeLoad` guard is UX only; the server function is the security boundary.
- The enforcement point is the session middleware, not a wrapper factory: the Start compiler only transforms literal `createServerFn` chains (Architecture §7, BACKLOG #24), so `functions.ts` must attach `sessionMiddleware` — the schema-guard test source-checks that it does.
