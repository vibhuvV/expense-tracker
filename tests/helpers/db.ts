/**
 * Server-test database harness (ADR-0013): a real PostgreSQL with ONE schema
 * per test process, so any number of agents can run tests concurrently.
 *
 * Isolation mechanics:
 * - a dedicated pool whose `connect` hook pins every acquired connection to
 *   this process's schema via `SET search_path`,
 * - Drizzle migrations applied from ./drizzle into that schema (a no-op until
 *   the first migration lands in Phase 1),
 * - `truncateAll()` emptying the schema between tests in later phases.
 *
 * SAFETY: the harness refuses to run against anything but the
 * `expense_tracker_test` database, and it never touches src/db/client.ts
 * (whose pool points at the dev database).
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'

import { env } from '../../src/lib/env'

/** Swaps the database name in a postgres URL (used to derive the test URL). */
function swapDatabaseName(url: string, database: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${database}`
  return parsed.toString()
}

const testDatabaseUrl =
  env.testDatabaseUrl ??
  swapDatabaseName(env.databaseUrl, 'expense_tracker_test')

/** Unique per process: pid keeps concurrent runs apart, random bytes reruns. */
export const schemaName = `test_${process.pid}_${randomBytes(4).toString('hex')}`

// The schema name is generated here and must be a plain identifier; assert it
// so a future refactor cannot interpolate anything else into SQL below.
if (!/^[a-z_][a-z0-9_]*$/.test(schemaName)) {
  throw new Error(`Unsafe schema name generated: ${schemaName}`)
}

/** The ONLY pool server tests may use; every connection lands in our schema. */
export const pool = new pg.Pool({
  connectionString: testDatabaseUrl,
  max: 5,
  // Startup-packet option instead of a pool `connect` hook: the server applies
  // search_path before the first query, so there is no checkout race. The
  // schema name is validated above and can only be a plain identifier.
  options: `-c search_path=${schemaName},public`,
})

pool.on('error', (error) => {
  // Without this handler an idle-client error crashes the test process.
  throw new Error(`Test database pool error: ${error.message}`)
})

let setupPromise: Promise<void> | undefined

/** Creates the schema and applies migrations. Idempotent per process. */
export function setupTestDb(): Promise<void> {
  setupPromise ??= (async () => {
    // Guard rail: never let tests run against the dev database.
    const guard = await pool.query<{ db: string }>(
      'SELECT current_database() AS db',
    )
    if (guard.rows[0]?.db !== 'expense_tracker_test') {
      throw new Error(
        `Server tests must run against expense_tracker_test, got "${guard.rows[0]?.db}". Check DATABASE_URL / TEST_DATABASE_URL.`,
      )
    }
    await pool.query(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`)
    // Fresh repos have no migrations yet (first schema lands in Phase 1);
    // mirror src/db/migrate.ts and skip instead of failing on the missing journal.
    if (existsSync('./drizzle/meta/_journal.json')) {
      await migrate(drizzle(pool), {
        migrationsFolder: './drizzle',
        // Keep the migrations ledger inside the process schema.
        migrationsSchema: schemaName,
      })
    }
  })()
  return setupPromise
}

/**
 * Empties every table in the process schema (later phases call this in
 * beforeEach). The migrations ledger is left intact.
 */
export async function truncateAll(): Promise<void> {
  await setupTestDb()
  const tables = await pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables
     WHERE schemaname = $1 AND tablename <> '__drizzle_migrations'`,
    [schemaName],
  )
  if (tables.rows.length === 0) return
  const list = tables.rows.map((row) => `"${row.tablename}"`).join(', ')
  await pool.query(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`)
}

/** Close the pool; call once in afterAll of the last server test file. */
export async function closePool(): Promise<void> {
  await pool.end()
}
