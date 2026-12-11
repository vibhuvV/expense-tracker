/**
 * Proves the schema-per-process isolation machinery (ADR-0013): a real
 * PostgreSQL, the expense_tracker_test database only, a schema unique to this
 * process, and a safe truncate.
 */
import { beforeAll, expect, test } from 'vitest'

// The harness pool stays OPEN for the whole fork (allowExitOnIdle + one
// shared process): closing it here would poison every file scheduled after
// this one, and file order is not guaranteed in filtered runs (ADR-0013).
import { pool, schemaName, setupTestDb, truncateAll } from '../helpers/db'

beforeAll(async () => {
  await setupTestDb()
})

test('the harness runs against the test database, in this process schema', async () => {
  const where = await pool.query<{
    db: string
    schema: string
    search_path: string
  }>(
    "SELECT current_database() AS db, current_schema() AS schema, current_setting('search_path') AS search_path",
  )
  expect(where.rows[0]?.db).toBe('expense_tracker_test')
  expect(where.rows[0]?.schema).toBe(schemaName)
  expect(where.rows[0]?.search_path).toContain(schemaName)
})

test('truncateAll empties the process schema without touching other schemas', async () => {
  // A scratch table in OUR schema only; other processes cannot see it.
  await pool.query(
    `CREATE TABLE IF NOT EXISTS ${schemaName}.truncate_probe (id int)`,
  )
  await pool.query(`INSERT INTO ${schemaName}.truncate_probe VALUES (1), (2)`)

  await truncateAll()

  const left = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM ${schemaName}.truncate_probe`,
  )
  expect(left.rows[0]?.count).toBe(0)

  await pool.query(`DROP TABLE IF EXISTS ${schemaName}.truncate_probe`)
})

test('connections from the pool are always pinned to the process schema', async () => {
  // Two fresh connections (pool max is 5); both must see the same search_path.
  const [first, second] = await Promise.all([
    pool.query('SHOW search_path'),
    pool.query('SHOW search_path'),
  ])
  expect(first.rows[0]?.search_path).toContain(schemaName)
  expect(second.rows[0]?.search_path).toContain(schemaName)
})
