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
- Lint rules forbid UI code importing `server/` code except `functions.ts`, and forbid `createServerFn` outside `src/server/`.
- `functions.ts` exports only server functions and types, so importing it from the client is safe.
