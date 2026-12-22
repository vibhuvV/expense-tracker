# ADR-0019 · Derived budget allowance

_Status: accepted (2026-12-21)_

## Context
Budgets are strictly monthly: one row per category per month, every figure computed when the month is read. [BUD-01](../BUD_01_ROLLOVER_BUDGETS_PLAN.md) adds rollover and annual budgets, whose allowance spans months — carried forward across a run of months, or a year to date — and a backdated transaction changes every later carry-in.

## Decision
Derive the allowance on read (BUD-01 decision D4, agreed by the owner on 2026-12-21). Nothing is stored: a pure fold in `src/features/budgets/periods.ts` walks the category's budget-row history plus one grouped spend-by-month aggregate and returns the allowance and its parts. Monthly budgets read exactly as before.

## Why
A stored per-month carry table would go stale on every backdated edit and would need the transactions feature to invalidate budgets — coupling two features that share nothing today but the ledger. A database trigger would move business logic into the schema, where the unit suite cannot test it.

## Alternatives rejected
- Stored period table (carry-in and carry-out per month) maintained on writes: stale-data risk and cross-feature invalidation.
- PostgreSQL trigger computing carries on insert: business logic in the database, invisible to reviewers.

## Consequences
- There is no cache to invalidate: a backdated edit changes later months the moment they are read, and the transaction forms warn instead of blocking (AC8.10).
- The fold is the future backfill — if a stored table is ever adopted, the same fold fills and refreshes it, so no work is lost.
- Only users with rollover or annual budgets pay more per month view: two statements, the row history and one grouped spend-by-month aggregate (Architecture §8). A user with only monthly budgets runs exactly the two queries it ran before.
