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
- Auth tables follow Better Auth's schema (kept in our repository and migrated by Drizzle); they are named `users`, `sessions`, `accounts`, `verifications`, `rate_limits` to avoid the reserved word `user` — the fifth table appears because we set `rateLimit.storage: "database"` (see the appendix).
- Email verification needs a mailer (ADR-0014).
- Sessions are rows in the database, so users stay signed in across server restarts and sessions can be revoked.
- Behind a proxy, the client-IP header used for rate limiting must be configured so it cannot be spoofed.

## Appendix — Verified API surface (better-auth 1.7.30, checked in node_modules 2026-12-11)

Verified against the installed packages (`better-auth@1.7.30`, `@better-auth/core@1.7.30`,
`@better-auth/drizzle-adapter@1.7.30`); paths below are inside those packages. The backend engineer writes
`src/db/schema/auth.ts` and `src/server/auth.ts` against **this**, not against the website docs.

**Adapter.** `import { drizzleAdapter } from "better-auth/adapters/drizzle"`, called as
`drizzleAdapter(db, { provider: "pg", schema, usePlural: true })` (`drizzle-adapter/dist/index.d.mts:6-59`).
The adapter resolves `schema[model]` and accesses columns by the Drizzle table's **property keys**
(`index.mjs:59-65`), so JS keys are Better Auth's field names (camelCase) while SQL names stay snake_case in
the column arguments. `usePlural: true` is required for the plural table names.

**Tables — five, with exact columns.** Core fields verified in `core/dist/db/schema/{user,session,account,verification}.mjs`;
`rate_limits` is added by `rateLimit.storage: "database"` and its schema key is `rateLimits` with `usePlural`
(`core/dist/db/get-tables.mjs:33-35`).

| Table | Columns (field → SQL column, type, nullability) |
| --- | --- |
| `users` | `id` text pk · `createdAt`→`created_at`, `updatedAt`→`updated_at` timestamptz not null · `email` text not null, unique · `emailVerified`→`email_verified` boolean not null default false · `name` text not null · `image` text null · **ours:** `defaultCurrency`→`default_currency` char(3) not null default 'INR' · `timeZone`→`time_zone` text not null default 'Asia/Kolkata' · `lastRecurringRunOn`→`last_recurring_run_on` date null |
| `sessions` | core id/created_at/updated_at · `userId`→`user_id` text not null → users.id · `expiresAt`→`expires_at` timestamptz not null · `token` text not null unique · `ipAddress`→`ip_address`, `userAgent`→`user_agent` text null |
| `accounts` | core id/created_at/updated_at · `providerId`→`provider_id`, `accountId`→`account_id`, `userId`→`user_id` text not null · `accessToken`, `refreshToken`, `idToken`, `scope`, `password` text null · `accessTokenExpiresAt`→`access_token_expires_at`, `refreshTokenExpiresAt`→`refresh_token_expires_at` timestamptz null |
| `verifications` | core id/created_at/updated_at · `value`, `identifier` text not null · `expiresAt`→`expires_at` timestamptz not null |
| `rate_limits` | `key` text not null · `count` integer not null · `lastRequest`→`last_request` bigint (epoch ms) not null |

The three `users` extras are configured as `user.additionalFields` with `input: false`
(`DBFieldAttributeConfig`, `core/dist/db/type.d.mts:30-115`): Better Auth never accepts them from client
input, and the **database defaults are authoritative**; the run stamp is written only by our repository.

**Options shape** (verified in `core/dist/types/init-options.d.mts`; line refs in parentheses):
- `emailAndPassword: { enabled: true, requireEmailVerification: true, minPasswordLength: 8 (default), sendResetPassword({ user, url, token }, request?), resetPasswordTokenExpiresIn: 3600 (default 1 h), revokeSessionsOnPasswordReset: true }` (692-804).
- `emailVerification: { sendVerificationEmail({ user, url, token }, request?), expiresIn: 3600, sendOnSignUp: true }` (626-688).
- `rateLimit: { enabled: true, window: 10, max: 100, storage: "database", customRules: { "/sign-in/email": { window: 10, max: 3 }, "/sign-up/email": { window: 10, max: 3 } } }` — custom-rule keys are endpoint paths (203-233).
- `trustedOrigins: [env.appOrigin]` (1268) · `telemetry: { enabled: false }` — an **object**, not a boolean (1552-1565).
- `databaseHooks.user.create.after: (user, ctx: GenericEndpointContext | null) => Promise<void>` — seeds categories and settings (1283-1300).
- `tanstackStartCookies()` — export `better-auth/tanstack-start` (`integrations/tanstack-start.d.mts:18`); it must be the **last** plugin so cookies set on the server reach the response.
