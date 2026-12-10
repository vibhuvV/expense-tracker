/**
 * Zod-validated environment. Parsed once at module load; the process refuses
 * to start when something required is missing or malformed, and the error
 * names the offending variable.
 *
 * SERVER-ONLY by convention: client code must never import this module. It
 * reads `process.env` and may carry secrets (the ESLint ban lands in task
 * 0.8). Modules that run in the browser must reach it only through server
 * function handlers or middleware server callbacks.
 *
 * Loading uses Node's built-in env-file loader (no dotenv dependency). A
 * missing `.env` is fine — values then come from the real environment, which
 * is how production runs.
 */
import { z } from 'zod'

if (typeof process !== 'undefined') {
  try {
    process.loadEnvFile()
  } catch {
    // No .env in this environment — real environment variables are the source.
  }
}

/** Empty-string env values mean "unset" (e.g. `CRON_SECRET=` in .env). */
const emptyAsUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value

const optionalString = z.preprocess(emptyAsUndefined, z.string().optional())

const optionalUrl = z.preprocess(emptyAsUndefined, z.url().optional())

const postgresUrl = z.string().refine(
  (value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'postgres:' || url.protocol === 'postgresql:'
    } catch {
      return false
    }
  },
  { error: 'must be a postgres:// or postgresql:// URL' },
)

const envSchema = z.object({
  /** Dev database (`docker compose up -d`). Required from Phase 0. */
  DATABASE_URL: postgresUrl,
  /**
   * Test database. The server-test harness (task 0.5) normally derives it by
   * swapping the database name in DATABASE_URL to `expense_tracker_test`;
   * this variable is only an explicit override, so nothing else is needed
   * here for it.
   */
  TEST_DATABASE_URL: postgresUrl.optional(),
  /** Trusted origin for CSRF checks and auth redirects (Phase 1). */
  APP_ORIGIN: z.preprocess(
    emptyAsUndefined,
    z.url().default('http://localhost:3000'),
  ),
  /** Required from Phase 1 (task 1.2); optional until then. */
  BETTER_AUTH_SECRET: optionalString,
  BETTER_AUTH_URL: optionalUrl,
  /** Boolean-ish string on purpose: env files only hold strings. */
  SIGNUPS_ENABLED: z.preprocess(
    emptyAsUndefined,
    z.enum(['true', 'false']).default('true'),
  ),
  EMAIL_PROVIDER: z.preprocess(
    emptyAsUndefined,
    z.enum(['console', 'file']).default('console'),
  ),
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  /** Recurring-materialiser cron (Phase 4). The cron route is 404 while unset. */
  CRON_SECRET: optionalString,
})

const parsed = envSchema.safeParse(
  typeof process !== 'undefined' ? process.env : {},
)

if (!parsed.success) {
  const described = parsed.error.issues.map((issue) => {
    const name = issue.path.join('.') || '(env)'
    const value =
      typeof process !== 'undefined'
        ? process.env[String(issue.path[0])]
        : undefined
    const reason =
      value === undefined || value === ''
        ? 'is required'
        : `is invalid: ${issue.message}`
    return `${name} ${reason}`
  })
  throw new Error(
    `The app refuses to start with missing or invalid environment variables. Fix .env and restart:\n  - ${described.join('\n  - ')}`,
  )
}

const data = parsed.data

export const env = {
  databaseUrl: data.DATABASE_URL,
  testDatabaseUrl: data.TEST_DATABASE_URL,
  appOrigin: data.APP_ORIGIN,
  betterAuthSecret: data.BETTER_AUTH_SECRET,
  betterAuthUrl: data.BETTER_AUTH_URL,
  signupsEnabled: data.SIGNUPS_ENABLED === 'true',
  emailProvider: data.EMAIL_PROVIDER,
  googleClientId: data.GOOGLE_CLIENT_ID,
  googleClientSecret: data.GOOGLE_CLIENT_SECRET,
  cronSecret: data.CRON_SECRET,
} as const

export type Env = typeof env
