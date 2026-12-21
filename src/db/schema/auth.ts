/**
 * Better Auth tables (ADR-0003, appendix — the verified column contract).
 *
 * Drizzle owns the migration; Better Auth owns the writes. The adapter
 * resolves tables by their export key and columns by their property names,
 * so the JS keys ARE Better Auth's field names (camelCase) while the SQL
 * names stay snake_case in the column arguments. Export keys are the plural
 * model names (`usePlural: true`): users, sessions, accounts, verifications,
 * rateLimits.
 *
 * The `users` extras (default_currency, time_zone, date_format,
 * last_recurring_run_on) are declared in src/server/auth.ts as
 * user.additionalFields with `input: false`: Better Auth never accepts them
 * from client input and the database defaults below are authoritative. The
 * run stamp is written only by the recurring materialiser's repository
 * (Phase 4).
 *
 * UUID generation stays application-side: Better Auth is configured with
 * `advanced.database.generateId: () => crypto.randomUUID()` (the function
 * form — the `"uuid"` shorthand means "Postgres generates", which the pg
 * Drizzle adapter does not honour for these tables), so ids are plain
 * `text` primary keys.
 */
import {
  bigint,
  boolean,
  char,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import { DEFAULT_DATE_FORMAT } from '../../features/auth/contracts'

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    investmentReporting: boolean('investment_reporting')
      .notNull()
      .default(false),
    investmentReviewed: boolean('investment_reviewed').notNull().default(false),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Ours (ADR-0003 appendix + Architecture §5): defaults set here are the
    // single source until the user changes them (AC1.9).
    defaultCurrency: char('default_currency', { length: 3 })
      .notNull()
      .default('INR'),
    timeZone: text('time_zone').notNull().default('Asia/Kolkata'),
    /** Display format for calendar days; the allowed values are the
     * DATE_FORMATS tuple (src/features/auth/contracts.ts), validated at the
     * boundary — the column stays free text like time_zone (no DB check). */
    dateFormat: text('date_format').notNull().default(DEFAULT_DATE_FORMAT),
    /** Last day the recurring engine materialised for this user; ISO YYYY-MM-DD. */
    lastRecurringRunOn: date('last_recurring_run_on', { mode: 'string' }),
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)],
)

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('sessions_token_unique').on(t.token),
    index('sessions_user_id_idx').on(t.userId),
  ],
)

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', {
      withTimezone: true,
    }),
    scope: text('scope'),
    idToken: text('id_token'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('accounts_user_id_idx').on(t.userId)],
)

export const verifications = pgTable('verifications', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
})

/**
 * Present because rate limiting runs with `storage: "database"` in production
 * (ADR-0003). Epoch milliseconds as bigint (ADR-0005 money rule analog: parsed
 * to `number` at the driver boundary in src/db/client.ts).
 */
export const rateLimits = pgTable(
  'rate_limits',
  {
    id: text('id').primaryKey(),
    key: text('key').notNull(),
    count: integer('count').notNull(),
    /** Epoch milliseconds; `mode: 'number'` keeps it a JS `number` (never bigint). */
    lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
  },
  (t) => [uniqueIndex('rate_limits_key_unique').on(t.key)],
)

/**
 * MCP OAuth provider tables (Phase 10, docs/MCP_IMPLEMENTATION_PLAN.md step
 * 2). Written by the mcp() plugin (@better-auth/mcp) and the jwt() plugin's
 * key store through the same drizzle adapter as the core tables above — the
 * column contract is the plugin schema Better Auth 1.7.30 infers (the exact
 * set `@better-auth/cli generate` emits for this plugin list), folded into
 * this file's conventions: text PKs generated application-side, camelCase
 * JS keys, snake_case columns, FKs to users.id cascade.
 *
 * Export keys under `usePlural: true` are the adapter's resolved model
 * names: the oauth* models pluralise plainly, but the JWT plugin's model is
 * ALREADY plural ("jwks"), so the adapter resolves it to `jwkss` (model +
 * "s") — verified against the runtime getModelName and the CLI's own
 * generator for this exact plugin list.
 *
 * `disabledPaths: ['/token']` (src/server/auth.ts) keeps the JWT plugin's
 * session-JWT minting endpoint closed; /oauth2/token is unaffected.
 */

/** Signing keys for the MCP access tokens (jwt() plugin). */
export const jwkss = pgTable('jwkss', {
  id: text('id').primaryKey(),
  publicKey: text('public_key').notNull(),
  privateKey: text('private_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  alg: text('alg'),
  crv: text('crv'),
})

/** OAuth clients — CIMD-discovered ChatGPT clients live here. */
export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: text('id').primaryKey(),
    /** UNIQUE constraint (not just an index): other tables FK to it. */
    clientId: text('client_id')
      .notNull()
      .unique('oauth_clients_client_id_unique'),
    clientSecret: text('client_secret'),
    /** The https client_id URL a CIMD client identified itself with. */
    clientDiscoveryId: text('client_discovery_id'),
    disabled: boolean('disabled').default(false),
    skipConsent: boolean('skip_consent'),
    enableEndSession: boolean('enable_end_session'),
    subjectType: text('subject_type'),
    scopes: text('scopes').array(),
    clientCredentialsScopes: text('client_credentials_scopes')
      .array()
      .default([]),
    // The user who consented through this client, when any.
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    // Client metadata document fields (CIMD).
    name: text('name'),
    uri: text('uri'),
    icon: text('icon'),
    contacts: text('contacts').array(),
    tos: text('tos'),
    policy: text('policy'),
    softwareId: text('software_id'),
    softwareVersion: text('software_version'),
    softwareStatement: text('software_statement'),
    redirectUris: text('redirect_uris').array().notNull(),
    postLogoutRedirectUris: text('post_logout_redirect_uris').array(),
    backchannelLogoutUri: text('backchannel_logout_uri'),
    backchannelLogoutSessionRequired: boolean(
      'backchannel_logout_session_required',
    ),
    tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
    applicationType: text('application_type'),
    // Inline jwks or a jwks_uri for private_key_jwt clients.
    jwks: text('jwks'),
    jwksUri: text('jwks_uri'),
    grantTypes: text('grant_types').array(),
    responseTypes: text('response_types').array(),
    requirePKCE: boolean('require_pkce'),
    dpopBoundAccessTokens: boolean('dpop_bound_access_tokens').default(false),
    referenceId: text('reference_id'),
    metadata: jsonb('metadata'),
  },
  (t) => [index('oauth_clients_user_id_idx').on(t.userId)],
)

/** Protected resources (RFC 8707) — the /mcp resource is seeded here. */
export const oauthResources = pgTable(
  'oauth_resources',
  {
    id: text('id').primaryKey(),
    /** UNIQUE constraint (not just an index): oauth_client_resources FKs to it. */
    identifier: text('identifier')
      .notNull()
      .unique('oauth_resources_identifier_unique'),
    name: text('name').notNull(),
    accessTokenTtl: integer('access_token_ttl'),
    refreshTokenTtl: integer('refresh_token_ttl'),
    signingAlgorithm: text('signing_algorithm'),
    signingKeyId: text('signing_key_id'),
    allowedScopes: text('allowed_scopes').array(),
    customClaims: jsonb('custom_claims'),
    dpopBoundAccessTokensRequired: boolean(
      'dpop_bound_access_tokens_required',
    ).default(false),
    disabled: boolean('disabled').default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
    policyVersion: integer('policy_version').default(1),
    metadata: jsonb('metadata'),
  },
  (t) => [index('oauth_resources_name_idx').on(t.name)],
)

/** Which clients may request which resources (composite pair is unique). */
export const oauthClientResources = pgTable(
  'oauth_client_resources',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    resourceId: text('resource_id')
      .notNull()
      .references(() => oauthResources.identifier, { onDelete: 'cascade' }),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex('oauth_client_resources_pair_unique').on(
      t.clientId,
      t.resourceId,
    ),
    index('oauth_client_resources_client_id_idx').on(t.clientId),
    index('oauth_client_resources_resource_id_idx').on(t.resourceId),
  ],
)

/** Opaque refresh tokens (offline_access); rotated on every refresh. */
export const oauthRefreshTokens = pgTable(
  'oauth_refresh_tokens',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    revoked: timestamp('revoked', { withTimezone: true }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    rotationReplayResponse: text('rotation_replay_response'),
    rotationReplayExpiresAt: timestamp('rotation_replay_expires_at', {
      withTimezone: true,
    }),
    authTime: timestamp('auth_time', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (t) => [
    uniqueIndex('oauth_refresh_tokens_token_unique').on(t.token),
    index('oauth_refresh_tokens_client_id_idx').on(t.clientId),
    index('oauth_refresh_tokens_session_id_idx').on(t.sessionId),
    index('oauth_refresh_tokens_user_id_idx').on(t.userId),
    index('oauth_refresh_tokens_auth_code_id_idx').on(t.authorizationCodeId),
  ],
)

/** Opaque access tokens, kept only for introspection/revocation. */
export const oauthAccessTokens = pgTable(
  'oauth_access_tokens',
  {
    id: text('id').primaryKey(),
    token: text('token'),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    referenceId: text('reference_id'),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    refreshId: text('refresh_id').references(() => oauthRefreshTokens.id, {
      onDelete: 'cascade',
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    revoked: timestamp('revoked', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (t) => [
    uniqueIndex('oauth_access_tokens_token_unique').on(t.token),
    index('oauth_access_tokens_client_id_idx').on(t.clientId),
    index('oauth_access_tokens_session_id_idx').on(t.sessionId),
    index('oauth_access_tokens_user_id_idx').on(t.userId),
    index('oauth_access_tokens_auth_code_id_idx').on(t.authorizationCodeId),
    index('oauth_access_tokens_refresh_id_idx').on(t.refreshId),
  ],
)

/** A user's accepted scopes for one client (the consent record). */
export const oauthConsents = pgTable(
  'oauth_consents',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    referenceId: text('reference_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    scopes: text('scopes').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index('oauth_consents_client_id_idx').on(t.clientId),
    index('oauth_consents_user_id_idx').on(t.userId),
  ],
)

/** Single-use private_key_jwt assertion jti guard (id = the jti digest). */
export const oauthClientAssertions = pgTable('oauth_client_assertions', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})
