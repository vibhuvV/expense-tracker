# ADR-0015 · Soft delete and a revision log

_Status: accepted (2026-12-11)_

## Context
Financial history must not disappear through a mis-tap, and edits should be explainable later.

## Decision
Soft delete (`deleted_at`) for transactions, recurring rules, budgets, goals and net-worth accounts, with a Trash page and restore. Categories use `is_archived` instead. Every create, update, delete and restore of those entities writes an `entity_revisions` row with the changed fields (JSON diff).

## Why
Cheap insurance against data loss and a clear audit trail. Reports simply filter `deleted_at is null`.

## Alternatives rejected
- Hard delete only: unrecoverable.
- Full event sourcing: far more than iteration 1 needs.

## Consequences
- Every list and aggregate filters soft-deleted rows through one shared query helper.
- Net-worth snapshots and the recurring ledger are not soft-deleted: they are history by definition.
- Deleting a category is blocked by the database while any transaction, including a soft-deleted one, still references it.
