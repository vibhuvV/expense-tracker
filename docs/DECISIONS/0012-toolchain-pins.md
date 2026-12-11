# ADR-0012 · Exact toolchain pins

_Status: accepted (2026-12-11); amended 2026-12-11 — dependency freeze lifted, prefer-tested-packages policy._

## Context
The ecosystem moved during 2026. TypeScript `latest` is 7.0 (the native compiler), Drizzle v1 is a release candidate, and TanStack Start 1.x minors can include breaking changes.

## Decision
Pin exactly (pnpm `save-exact`): TypeScript ~6.0.3, typescript-eslint 8.x, drizzle-orm 0.45.x, drizzle-kit 0.31.x, TanStack Start and Router 1.17x, Node 26. Upgrade only as an explicit task.

## Why
typescript-eslint declares `typescript <6.1.0`, so installing `latest` would break lint. Drizzle v1 is not generally available. Start's 1.x line documents breaking changes in minor releases.

## Alternatives rejected
- Following `latest` tags: guaranteed breakage at random times.
- Automated dependency updates now: valuable later, once majors are pinned.

## Consequences
- Every upgrade is a small, deliberate change with its own verification.
- 2026-12-11 (Phase 1, owner-approved experiment): nitro 3.0.260610-beta → 3.0.261103-rc was tried to fix BACKLOG #23 and reverted — the RC did not fix the serverFn registry. Pin unchanged.
- Known follow-ups tracked in the backlog: Drizzle v1 when it becomes `latest`; TypeScript 7 when typescript-eslint supports it.
- The Drizzle website currently documents v1 syntax; the installed package's types are the reference.
- Pins resolved at Phase 0 scaffold time: @tanstack/react-start 1.170.1, @tanstack/react-router 1.171.0, nitro 3.0.260610-beta (the official template pin), vite 8.4.2, tailwindcss 4.3.5 and daisyui 5.8.3.
- Amended 2026-12-11 (Phase 4, owner): the dependency freeze is **lifted** — "packages are always better tested; if a package does something efficiently, install it." New policy: prefer a well-tested package over hand-rolled logic, but every addition is still pinned EXACT (`save-exact`) and upgrades stay deliberate tasks. Core-stack swaps (framework, database/ORM, auth) are unaffected and still need owner sign-off. First adopters: focus-trap-react@12.0.4 (modal focus trap), date-fns@4.4.0 (calendar-day arithmetic, ADR-0006 amendment), react-day-picker@10.0.2 (calendar picker UI).
