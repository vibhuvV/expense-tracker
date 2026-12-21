/**
 * Better Auth instance (ADR-0003). Server-only infrastructure: imported by
 * the route handler (src/routes/api/auth/$.ts) and, later, by the session
 * middleware — never by client code.
 *
 * Security boundary notes:
 * - `requireEmailVerification` blocks unverified sign-in (AC1.1).
 * - `disableSignUp` follows SIGNUPS_ENABLED so the sign-up ENDPOINT (not just
 *   the UI) closes (AC1.8).
 * - `revokeSessionsOnPasswordReset` + database sessions give AC1.6.
 * - Rate limiting is explicit (library default is off in development):
 *   100 req/10 s general, 3 req/10 s on the credential endpoints, memory
 *   storage in development and database storage (rate_limits table) in
 *   production (AC1.4).
 * - Enumeration safety (AC1.2, AC1.6) is Better Auth's built-in sign-up and
 *   reset behaviour; the mail callbacks keep responses indistinguishable.
 */
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { jwt } from 'better-auth/plugins'
import { mcp } from '@better-auth/mcp'
import { cimd } from '@better-auth/cimd'
// Node metadata transport (ADR-approved for Vercel's Node runtime): resolve-
// once DNS validation, connection pinning, no redirects.
import { fetchClientMetadataResource } from '@better-auth/cimd/node'

import { db } from '../db/client'
import * as schema from '../db/schema'
import { env } from '../lib/env'
// Categories seed hook (AC1.9). Only this service-level function — never the
// repo, schema or db modules — so auth stays decoupled from feature internals.
import { seedUserDefaults } from '../features/categories/server/service'
import { DEFAULT_DATE_FORMAT } from '../features/auth/contracts'
import { sendMail } from './mailer'

const googleConfigured =
  Boolean(env.googleClientId) && Boolean(env.googleClientSecret)

const isProduction = process.env.NODE_ENV === 'production'

/**
 * Canonical MCP protected-resource identifier (RFC 8707/9728): the auth
 * origin + /mcp. Issued access tokens are audience-bound to it and the
 * /mcp route enforces the same value. HTTPS in production; HTTP only on a
 * loopback host (development preview) — the same rule the plugin applies,
 * checked here for a clear startup error instead of a runtime one.
 */
export const mcpResource = (() => {
  const origin = env.betterAuthUrl.replace(/\/+$/, '')
  const url = new URL(`${origin}/mcp`)
  // Same rule the plugin applies (validateMcpResource): HTTPS always, HTTP
  // only on a loopback host (local dev/preview) — never credentials, query
  // or fragment. Checked here for a named startup error.
  const loopback =
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '::1' ||
    url.hostname === '[::1]' ||
    url.hostname.endsWith('.localhost')
  const protocolOk =
    url.protocol === 'https:' || (url.protocol === 'http:' && loopback)
  if (!protocolOk) {
    throw new Error(
      `MCP resource must be an HTTPS URL (HTTP only on loopback), got ${url.toString()} (BETTER_AUTH_URL).`,
    )
  }
  if (url.search !== '' || url.hash !== '') {
    throw new Error(
      `MCP resource must have no query or fragment, got ${url.toString()} (BETTER_AUTH_URL).`,
    )
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error(
      `MCP resource must have no credentials, got ${url.toString()} (BETTER_AUTH_URL).`,
    )
  }
  return url.toString()
})()

export const auth = betterAuth({
  secret: env.betterAuthSecret,
  baseURL: env.betterAuthUrl,
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema,
    usePlural: true,
  }),
  advanced: {
    // UUID ids, generated application-side (project convention) via
    // crypto.randomUUID. The string shorthand "uuid" is NOT usable here: with
    // the pg Drizzle adapter it means "the database generates UUIDs", and
    // inserts then omit `id` entirely (verified — sign-up failed with a null
    // id before switching to the function form).
    database: { generateId: () => crypto.randomUUID() },
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    minPasswordLength: 8,
    resetPasswordTokenExpiresIn: 3600,
    revokeSessionsOnPasswordReset: true,
    disableSignUp: !env.signupsEnabled,
    sendResetPassword: async ({ user, url }) => {
      await sendMail({
        to: user.email,
        subject: 'Reset your Expense Tracker password',
        text:
          `Hi ${user.name},\n\nWe received a request to reset your Expense Tracker password. ` +
          `Open this single-use link (valid for 1 hour):\n\n${url}\n\n` +
          `If this wasn't you, no action is needed — your password stays unchanged.`,
      })
    },
  },
  emailVerification: {
    sendVerificationEmail: async ({ user, url }) => {
      await sendMail({
        to: user.email,
        subject: 'Verify your email — Expense Tracker',
        text:
          `Hi ${user.name},\n\nWelcome to Expense Tracker. Confirm this is your email address:\n\n${url}\n\n` +
          `The link is valid for 1 hour. If you didn't sign up, you can ignore this mail.`,
      })
    },
    expiresIn: 3600,
    sendOnSignUp: true,
  },
  rateLimit: {
    enabled: true,
    window: 10,
    max: 100,
    storage: isProduction ? 'database' : 'memory',
    customRules: {
      '/sign-in/email': { window: 10, max: 3 },
      '/sign-up/email': { window: 10, max: 3 },
    },
  },
  // The JWT plugin's /token endpoint mints SESSION JWTs on demand — exactly
  // the session-JWT/access-token confusion the MCP docs warn about. The MCP
  // access tokens come from /oauth2/token, which this does not touch.
  disabledPaths: ['/token'],
  trustedOrigins: [env.appOrigin],
  telemetry: { enabled: false },
  user: {
    additionalFields: {
      // DB defaults in src/db/schema/auth.ts are authoritative (ADR-0003
      // appendix); Better Auth never takes these from client input (input:
      // false). The `defaultValue` values mirror those column defaults —
      // they are what makes the enumeration-safe synthetic user on a
      // duplicate sign-up byte-identical to a fresh sign-up response (AC1.2);
      // without them the synthetic user returns nulls and leaks which
      // emails are registered.
      defaultCurrency: {
        type: 'string',
        input: false,
        required: false,
        defaultValue: 'INR',
      },
      timeZone: {
        type: 'string',
        input: false,
        required: false,
        defaultValue: 'Asia/Kolkata',
      },
      investmentReporting: {
        type: 'boolean',
        input: false,
        required: false,
        defaultValue: false,
      },
      dateFormat: {
        type: 'string',
        input: false,
        required: false,
        defaultValue: DEFAULT_DATE_FORMAT,
      },
      lastRecurringRunOn: { type: 'date', input: false, required: false },
    },
  },
  // socialProviders: presence of both Google variables enables the provider
  // (AC1.7); the UI hides the button when auth.api reports none configured.
  ...(googleConfigured
    ? {
        socialProviders: {
          google: {
            clientId: env.googleClientId!,
            clientSecret: env.googleClientSecret!,
          },
        },
      }
    : {}),
  // databaseHooks.user.create.after seeds the 18 default categories (AC1.9,
  // ADR-0003 appendix). Better Auth runs the hook AFTER the user row commits
  // (with-hooks.mjs queueAfterTransactionHook), so the seed's foreign key is
  // satisfiable, and the duplicate-email path returns before createUser — the
  // hook never runs for the enumeration-safe duplicate response (AC1.2).
  // seedUserDefaults is idempotent (on conflict do nothing) and inserts in one
  // transaction, so a retried sign-up cannot fail here.
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          await seedUserDefaults(user.id)
        },
      },
    },
  },
  plugins: [
    // Signs the MCP access tokens (RS256 JWKs in the jwks table).
    // disableSettingJwtHeader: the JWT plugin must not overwrite session
    // responses' auth headers — only the OAuth provider mints bearer tokens.
    jwt({ disableSettingJwtHeader: true }),
    // MCP OAuth provider (docs/plugins/mcp, pinned 1.7.30 API). Registration
    // is opt-in and NOT enabled: CIMD below is the only registration path
    // (MCP deprecates DCR; unauthenticated DCR is a documented risk).
    // refreshTokenReuseInterval: 0 keeps strict refresh-token replay
    // handling (no reuse window).
    mcp({
      loginPage: '/login',
      consentPage: '/consent',
      resource: mcpResource,
      // Card discovery and payment corrections require separate consent.
      scopes: [
        'openid',
        'profile',
        'offline_access',
        'transactions:create',
        'transactions:read',
        'cards:read',
        'transactions:edit',
      ],
      refreshTokenReuseInterval: 0,
    }),
    // Client ID Metadata Documents — the MCP 2026-07-28 registration path.
    cimd({
      fetchClientMetadataResource,
      metadataProfile: 'mcp-2026-07-28',
    }),
    // Must stay LAST so cookies set on the server reach the response
    // (ADR-0003, Architecture §7).
    tanstackStartCookies(),
  ],
})
