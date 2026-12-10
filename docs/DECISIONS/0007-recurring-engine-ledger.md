# ADR-0007 · Recurring engine with an idempotent ledger

_Status: accepted (2026-12-11)_

## Context
Recurring rules must create real transactions on schedule, stay accurate when amounts change, and never duplicate, even if the app is closed for weeks or two requests race at midnight.

## Decision
Rules plus an occurrences ledger. `recurring_occurrences (rule_id, due_date)` is unique and is the idempotency key. Materialisation computes due dates with a pure function, inserts the ledger row with `on conflict do nothing`, and creates the transaction in the same database transaction only when the insert returned a row. Each rule has `generate_from_date`, the first date that may be generated.

## Why
"Insert the key first" makes re-running safe by construction. The ledger also remembers what was generated, even after the user edits or deletes the transaction.

## Alternatives rejected
- A unique index on transactions alone: breaks when a generated transaction is edited or purged.
- Pre-generating future transactions: pollutes history when plans change.
- Storing projected upcoming bills: unnecessary; they are computed from rules on the fly.

## Consequences
- Editing a rule affects only occurrences not yet generated (what the spec asks for).
- New rules do not backfill before their creation day; resuming a paused rule never backfills the pause. Both are stated in the UI.
- Month-end policy is "clamp to the last day".
- A rule that has generated transactions can only be cancelled, not deleted.
