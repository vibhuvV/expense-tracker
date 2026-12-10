# ADR-0003 · Better Auth for authentication

_Status: accepted (2026-12-11)_

## Context
Email + password with verification, Google sign-in, and sessions are required. Password cryptography must not be hand-written.

## Decision
Better Auth 1.7.x with the Drizzle adapter, database sessions, and the `tanstackStartCookies()` plugin. Mounted as a server route at `/api/auth/*`.

## Why
A maintained library handles the parts that are easy to get wrong: password hashing (scrypt by default), origin checks, Fetch-Metadata login-CSRF protection, built-in rate limiting and user-enumeration-safe sign-up. It has an official TanStack Start integration.

## Alternatives rejected
- Auth.js: weaker control over sessions and storage; historically Next.js-centric.
- Clerk or Auth0: a hosted service is an external integration and a vendor lock-in.
- Hand-rolled auth: forbidden by project policy.

## Consequences
- Auth tables follow Better Auth's schema (kept in our repository and migrated by Drizzle); they are named `users`, `sessions`, `accounts`, `verifications` to avoid the reserved word `user`.
- Email verification needs a mailer (ADR-0014).
- Sessions are rows in the database, so users stay signed in across server restarts and sessions can be revoked.
- Behind a proxy, the client-IP header used for rate limiting must be configured so it cannot be spoofed.
