# ADR-0008 · Lazy materialisation with an optional cron

_Status: accepted (2026-12-11)_

## Context
Iteration 1 has no worker or queue, and the app may be deployed on serverless hosting.

## Decision
Materialisation runs (a) lazily inside every protected server function, guarded by `users.last_recurring_run_on` so it runs at most once per user per day, and (b) optionally from `POST /api/cron/recurring`, protected by `CRON_SECRET` and disabled when the secret is unset.

## Why
Lazy runs make the app correct whenever the user looks at it; the cron only adds freshness when nobody is looking. Both paths call the same idempotent function.

## Alternatives rejected
- In-process timers: die with the process and duplicate across instances.
- Requiring an external scheduler: another moving part for a single-user app.

## Consequences
- The first request of a user's day does slightly more work; later requests cost nothing extra because the stamp arrives with the session.
- A failing rule is logged and skipped so that one bad rule cannot lock a user out; it is retried the next day.
- The cron path still works one user scope at a time and has no unscoped access to data.
- A rule starting today posts its first transaction on the next request, which also makes end-to-end testing simple.
