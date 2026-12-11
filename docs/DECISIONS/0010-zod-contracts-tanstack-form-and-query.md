# ADR-0010 · Zod contracts with TanStack Form and TanStack Query

_Status: accepted (2026-12-11)_

## Context
Validation must run on the server and still produce typed, friendly errors in the UI, with one source of truth for types.

## Decision
Zod 4 schemas in each feature's `schema.ts` are the single source of truth for everything that crosses a boundary (form to server-function input, service results to UI). Types are derived with `z.infer`. Server functions validate through `@tanstack/zod-adapter`; TanStack Query manages server state. **Amendment (Phase 1, verified):** TanStack Form v1.33+ accepts Standard Schema values directly, so forms pass the Zod schema itself (no adapter); `zodValidator` remains for router `validateSearch`, which requires the adapter form. `@tanstack/zod-adapter` still declares a zod 3 peer (backlog #21) — revisit at Phase 2/3 forms.

## Why
One schema has three uses (TypeScript type, server validation, form validation), so nothing can drift.

## Alternatives rejected
- React Hook Form: equally capable; a second API to learn next to the TanStack router, form and query trio.
- drizzle-zod: ties API contracts to table shape, while API inputs legitimately differ (an amount arrives as a string).
- Hand-written `fetch` wrappers: no cache coordination and no SSR dehydration.

## Consequences
- Drizzle types never leave the data layer; services map rows to DTOs defined by Zod.
- Query keys are per feature and each aggregate has one invalidation helper.
- Amounts cross the wire as numbers (paise) and are formatted only by `formatMoney()`.
