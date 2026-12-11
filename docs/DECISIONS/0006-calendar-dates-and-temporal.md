# ADR-0006 · Calendar dates as strings, time zones through native Temporal

_Status: accepted (2026-12-11); amended 2026-12-11 — date-fns owns calendar-day arithmetic inside `src/lib/dates.ts`; Temporal keeps `todayIn`._

## Context
A transaction happens on a day, not at an instant. Storing JavaScript `Date` objects shifts days for a user in Asia/Kolkata (UTC+5:30), and recurring rules need correct month-end behaviour.

## Decision
Day columns are PostgreSQL `date`, read and written as `YYYY-MM-DD` strings (Drizzle `mode: 'string'`). "Today" is computed on the server in the user's time zone (`users.time_zone`, default `Asia/Kolkata`) with native `Temporal` and handed to the client. `created_at` / `updated_at` are `timestamptz`.

**Amended 2026-12-11 (Phase 4).** date-fns@4.4.0 (ADR-0012 policy, first adopter) now owns calendar-day **arithmetic** inside `src/lib/dates.ts` — internals only; the public ISO-string API is unchanged. `Date` objects are constructed **component-wise** only: never `parseISO`/`new Date(string)` and never `toISOString` for calendar days. The swap was proven with a 20,000-sample equivalence check against the previous Temporal implementation (month-end clamping matches `constrain`: 31 Jan + 1M = 28 Feb). Native Temporal keeps the one zoned instant→day conversion, `todayIn` — date-fns cannot do time zones. The recurring engine's pure core stays on Temporal this phase (owner agreed); revisit only if a real need appears. Unchanged: ISO strings cross every boundary, and the browser never converts an instant to a calendar day.

## Why
No time-zone conversion can corrupt a day that is stored as a day, and months become plain calendar ranges in SQL. `Temporal`'s default `constrain` overflow gives month-end clamping for free (31 Jan + 1 month = 28 Feb; + 2 months = 31 Mar), verified on Node 26.

## Alternatives rejected
- `timestamp` plus conversion in every query: the classic source of off-by-one-day bugs.
- `date-fns-tz` or Luxon: an extra dependency for what Node 26 now provides natively and TypeScript 6 types.
- A Temporal polyfill in the browser: unnecessary, because the client never computes "today". (Phase 3 note: `src/lib/dates.ts` arithmetic helpers such as `addMonths`/`monthRange` ARE used client-side for calendar UI — that is instant-independent day arithmetic, not an instant→day conversion. The RULE is: the client must never convert an instant to a calendar day; "today" always arrives from the server. When `time_zone` becomes user-settable in Phase 4, route loaders must supply "today" in the user's zone instead of re-deriving it client-side.)

## Consequences
- All day arithmetic lives in `src/lib/dates.ts` and returns ISO strings; the browser receives "today" from the server and never converts an instant.
- Every time-dependent service takes `now` as a parameter, so tests time-travel instead of waiting.
- Node 26 is required and pinned with `.nvmrc` and CI.
