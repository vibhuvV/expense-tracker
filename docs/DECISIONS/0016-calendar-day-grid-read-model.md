# ADR-0016 · /calendar day-grid read model

_Status: accepted (2026-12-11, Phase 4)_

## Context
The owner redesigned `/calendar` from a flat list with a date picker into a real month grid: every day cell shows income/expense totals, and clicking a day opens a day sheet. Summing listed transactions in the browser would ship every row of the month to the client and duplicate the projection logic the upcoming-bills list already owns.

## Decision
`calendarMonth` / `calendarDay` read models in `src/features/recurring/server/queries.ts`, per the §8 pattern (Architecture): posted totals as SQL grouped sums grouped by `(day, kind, currency)`, projections from the pure engine over active rules — never JS loops over raw transaction rows; DTOs shaped by Zod. One dedupe rule per day: a due occurrence counts **exactly once** — as its transaction once posted; engine projections appear only for future days, or for today while `recurring_occurrences` has no POSTED transaction for `(rule, due_date)`. A soft-deleted generated transaction does **not** resurrect a projection — the ledger row is the truth (ADR-0007).

## Why
The ledger already knows what posted; projections are pure functions of the rules. Deriving grid, day sheet and the 30-day upcoming list from one server-side model means they share the same projection semantics and can never disagree. Sums in SQL keep the cost proportional to the month, not to rows shipped to the browser.

## Alternatives rejected
- Client-side aggregation over listed rows: reimplements the dedupe rule in TypeScript and drifts from the upcoming list.
- Storing projections: a second truth that goes stale on every rule edit; ADR-0007 already rejected this for upcoming bills.

## Consequences
- The 30-day upcoming list and the month grid share one projection implementation; a semantic change updates both.
- Totals are per currency only, never summed across currencies (ADR-0005).
- `today` is always a parameter; past days never project, so history reflects only the ledger.
