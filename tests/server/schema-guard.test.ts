/**
 * Schema guard (ADR-0004, Architecture §7/§10, task 1.7). Two layers:
 *
 * 1. DATA-DRIVEN DDL check: every application table discovered in the Drizzle
 *    schema barrel must own its rows — `user_id` NOT NULL with a foreign key
 *    to users(id) ON DELETE CASCADE and a unique (id, user_id) index —
 *    verified against the REAL migrated DDL of this process's schema, so a
 *    Phase 3+ table is covered the moment it is added to the barrel, and a
 *    missing migration fails the build. Better Auth's five tables are exempt
 *    (ADR-0003: the adapter owns their shape).
 *
 * 2. SOURCE check (Architecture §7): every feature's server/functions.ts
 *    attaches `sessionMiddleware` — statically checkable, so a future function
 *    file that forgets the security boundary fails right here.
 *
 * This file never imports src/db/client (it introspects via the harness pool),
 * so it needs no connection-substitution mock (ADR-0013).
 */
import { readdirSync, readFileSync } from 'node:fs'

import { getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'
import { beforeAll, describe, expect, test } from 'vitest'

import * as schema from '../../src/db/schema'
import { pool, schemaName, setupTestDb } from '../helpers/db'

/** Better Auth-managed tables (ADR-0003) — exempt from the ownership guard. */
const AUTH_MANAGED_TABLES = new Set([
  'users',
  'sessions',
  'accounts',
  'verifications',
  'rate_limits',
])

/** SQL names of the application-owned tables, derived from the barrel. */
const schemaValues: unknown[] = Object.values(schema)
const appTableNames = [
  ...new Set(
    schemaValues
      // PgTable excludes pgEnum declarations and column objects.
      .filter((value): value is PgTable => is(value, PgTable))
      .map((table) => getTableName(table)),
  ),
].filter((name) => !AUTH_MANAGED_TABLES.has(name))

interface ColumnInfo {
  column_name: string
  is_nullable: string
}

beforeAll(async () => {
  await setupTestDb()
  const guard = await pool.query<{ db: string }>(
    'SELECT current_database() AS db',
  )
  expect(guard.rows[0]?.db).toBe('expense_tracker_test')
})

describe('schema guard: the barrel inventory', () => {
  test('the barrel exposes at least one application-owned table', () => {
    // Canary: without this the guards below could pass on an empty list.
    expect(appTableNames).toContain('categories')
  })

  test('every application table exists in the migrated process schema', async () => {
    for (const name of appTableNames) {
      const found = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = $2`,
        [schemaName, name],
      )
      expect(found.rows, `table "${name}" has a migration`).toHaveLength(1)
    }
  })
})

describe('schema guard: ownership columns (ADR-0004), table by table', () => {
  test.each(appTableNames)(
    '%s: user_id NOT NULL + cascade FK + unique (id, user_id)',
    async (table) => {
      // 1. user_id exists and is NOT NULL.
      const columns = await pool.query<ColumnInfo>(
        `SELECT column_name, is_nullable FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2 AND column_name = 'user_id'`,
        [schemaName, table],
      )
      expect(columns.rows, `${table}.user_id exists`).toHaveLength(1)
      expect(columns.rows[0]?.is_nullable).toBe('NO')

      // 2. A foreign key user_id → users(id) with ON DELETE CASCADE. Joining on
      //    attnum proves the constrained column IS user_id and the referenced
      //    column IS users.id (not just any FK on the table).
      const fk = await pool.query<{ confdeltype: string }>(
        `SELECT c.confdeltype
       FROM pg_constraint c
       JOIN pg_attribute child ON child.attrelid = c.conrelid
            AND child.attname = 'user_id' AND child.attnum = ANY (c.conkey)
       JOIN pg_attribute parent ON parent.attrelid = c.confrelid
            AND parent.attname = 'id' AND parent.attnum = ANY (c.confkey)
       WHERE c.contype = 'f'
         AND c.conrelid = $1::regclass
         AND c.confrelid = 'users'::regclass`,
        [`"${schemaName}"."${table}"`],
      )
      expect(fk.rows, `${table}.user_id → users(id) foreign key`).toHaveLength(
        1,
      )
      expect(fk.rows[0]?.confdeltype).toBe('c') // cascade

      // 3. A unique index over exactly (id, user_id), in that order — the
      //    composite target child tables must reference (ADR-0004). indkey's
      //    text form is `"<attnum> <attnum>"`; int2vector→smallint[] equality
      //    is unreliable (the vector keeps a 0-based lower bound, so the cast
      //    arrays compare unequal even with identical elements).
      const unique = await pool.query<{ indexname: string }>(
        `SELECT i.indexrelid::regclass::text AS indexname
       FROM pg_index i
       JOIN pg_attribute id_col ON id_col.attrelid = i.indrelid
            AND id_col.attname = 'id'
       JOIN pg_attribute user_col ON user_col.attrelid = i.indrelid
            AND user_col.attname = 'user_id'
       WHERE i.indrelid = $1::regclass
         AND i.indisunique
         AND NOT i.indisprimary
         AND i.indkey::text = id_col.attnum::text || ' ' || user_col.attnum::text`,
        [`"${schemaName}"."${table}"`],
      )
      expect(
        unique.rows,
        `${table} has a unique (id, user_id) index`,
      ).toHaveLength(1)
    },
  )
})

describe('schema guard: sessionMiddleware source check (Architecture §7)', () => {
  /** function modules found under src/features/<name>/server/functions.ts. */
  const functionFiles = readdirSync('src/features', { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `src/features/${entry.name}/server/functions.ts`)
    .filter((path) => {
      try {
        readFileSync(path)
        return true
      } catch {
        return false
      }
    })

  test('at least one server-function module exists (canary)', () => {
    expect(functionFiles.length).toBeGreaterThanOrEqual(1)
  })

  test.each(functionFiles)('%s attaches sessionMiddleware', (path) => {
    const source = readFileSync(path, 'utf8')
    expect(source, `${path} writes createServerFn chains`).toContain(
      'createServerFn(',
    )
    // The literal chain shape the Start compiler requires; the middleware
    // array must CONTAIN sessionMiddleware but may compose additional
    // middleware around it (Phase 2+ composed chains must not false-fail).
    // A file that drops sessionMiddleware drops the boundary and fails here.
    expect(source).toMatch(
      /\.middleware\(\s*\[[^\]]*\bsessionMiddleware\b[^\]]*\]/,
    )
  })
})
