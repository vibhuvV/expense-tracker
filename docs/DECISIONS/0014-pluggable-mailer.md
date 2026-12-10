# ADR-0014 · Pluggable mailer

_Status: accepted (2026-12-11)_

## Context
Email verification and password reset need email, but iteration 1 has no external integrations.

## Decision
`src/server/mailer.ts` selects a provider with `EMAIL_PROVIDER`: `console` (default in development; prints the link), `file` (tests and end-to-end; appends JSON lines to an outbox file), and a real provider (`resend` or `smtp`) added at deployment.

## Why
Authentication can be built and tested end to end today, and switching to a real provider later is a configuration change rather than a code change.

## Alternatives rejected
- A provider SDK now: an external dependency the spec excludes.
- Skipping verification: the spec requires it.

## Consequences
- Production deployment must configure a provider and a sending domain (Phase 9 checklist).
- Only the mailer knows how email is delivered; the rest of the code calls one function.
