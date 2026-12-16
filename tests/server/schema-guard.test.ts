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

/** Better Auth-managed tables (ADR-0003) — exempt from the ownership guard.
 * The OAuth-provider and JWT plugins (phase 10 MCP work) own their own
 * tables' shapes: oauth_clients / oauth_resources / oauth_client_resources /
 * oauth_client_assertions carry rows created BEFORE any user exists (CIMD
 * registration, resource binding), so the user_id NOT NULL guard cannot
 * apply to them. */
const AUTH_MANAGED_TABLES = new Set([
  'users',
  'sessions',
  'accounts',
  'verifications',
  'rate_limits',
  'jwkss',
  'oauth_clients',
  'oauth_resources',
  'oauth_client_resources',
  'oauth_refresh_tokens',
  'oauth_access_tokens',
  'oauth_consents',
  'oauth_client_assertions',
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

/**
 * True when `table` has an FK (`childCols` → `parentCols` on parent) with
 * the given delete action. Shared by the Phase 4 and Phase 6 guard blocks
 * below — the catalogue queries only need the test schema's pool.
 */
async function hasCompositeFk(
  table: string,
  childCols: [string, string],
  parent: string,
  parentCols: [string, string],
  expectedDelete: 'c' | 'r',
): Promise<boolean> {
  const rows = await pool.query<{ confdeltype: string }>(
    `SELECT c.confdeltype
       FROM pg_constraint c
       JOIN pg_attribute c1 ON c1.attrelid = c.conrelid
            AND c1.attname = $2 AND c1.attnum = ANY (c.conkey)
       JOIN pg_attribute c2 ON c2.attrelid = c.conrelid
            AND c2.attname = $3 AND c2.attnum = ANY (c.conkey)
       JOIN pg_attribute p1 ON p1.attrelid = c.confrelid
            AND p1.attname = $5 AND p1.attnum = ANY (c.confkey)
       JOIN pg_attribute p2 ON p2.attrelid = c.confrelid
            AND p2.attname = $6 AND p2.attnum = ANY (c.confkey)
       WHERE c.contype = 'f'
         AND c.conrelid = $1::regclass
         AND c.confrelid = $4::regclass`,
    [
      `"${schemaName}"."${table}"`,
      ...childCols,
      `"${schemaName}"."${parent}"`,
      ...parentCols,
    ],
  )
  return rows.rows.length === 1 && rows.rows[0]?.confdeltype === expectedDelete
}

/** True when `table` has an index over EXACTLY the given columns in order. */
async function hasIndexOn(
  table: string,
  columns: [string, ...string[]],
  unique: boolean,
): Promise<boolean> {
  const qualified = `"${schemaName}"."${table}"`
  const columnsRows = await pool.query<{
    attname: string
    attnum: number
  }>(
    `SELECT attname, attnum FROM pg_attribute
       WHERE attrelid = $1::regclass AND attnum > 0`,
    [qualified],
  )
  const attnumOf = new Map(
    columnsRows.rows.map((row) => [row.attname, String(row.attnum)]),
  )
  // indkey::text is the index's key attnums, space-separated, in order.
  const wanted = columns.map((name) => attnumOf.get(name)).join(' ')
  const indexes = await pool.query<{
    indkey: string
    indisunique: boolean
  }>(
    `SELECT indkey::text AS indkey, indisunique
       FROM pg_index
       WHERE indrelid = $1::regclass AND NOT indisprimary`,
    [qualified],
  )
  return indexes.rows.some(
    (row) => row.indkey === wanted && row.indisunique === unique,
  )
}

describe('schema guard: recurring engine invariants (Phase 4, task 4.2)', () => {
  test('recurring_rules: category FK, end_date >= start_date check', async () => {
    expect(
      await hasCompositeFk(
        'recurring_rules',
        ['category_id', 'user_id'],
        'categories',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
    const check = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'c'
         AND conrelid = '"${schemaName}"."recurring_rules"'::regclass
         AND pg_get_constraintdef(oid) LIKE '%end_date%start_date%'`,
    )
    expect(check.rows, 'end_date >= start_date check').toHaveLength(1)
  })

  test('recurring_rules: PARTIAL (user_id) index over active, non-deleted rules (finding 2)', async () => {
    const qualified = `"${schemaName}"."recurring_rules"`
    const attnum = await pool.query<{ attnum: string }>(
      `SELECT attnum::text FROM pg_attribute
       WHERE attrelid = $1::regclass AND attname = 'user_id'`,
      [qualified],
    )
    const indexes = await pool.query<{
      indkey: string
      pred: string | null
    }>(
      `SELECT indkey::text AS indkey,
              pg_get_expr(indpred, indrelid) AS pred
       FROM pg_index
       WHERE indrelid = $1::regclass AND NOT indisprimary`,
      [qualified],
    )
    // The materialiser's hot path: user_id leading, predicate on status and
    // deleted_at, so trashed/paused rows stay out of the index.
    const partial = indexes.rows.find(
      (row) =>
        row.indkey === attnum.rows[0]?.attnum &&
        row.pred !== null &&
        row.pred.includes("'active'") &&
        /deleted_at/i.test(row.pred) &&
        /null/i.test(row.pred),
    )
    expect(partial, 'partial active-rules index exists').toBeTruthy()
  })

  test('recurring_occurrences: unique (rule_id, due_date) idempotency key', async () => {
    expect(
      await hasIndexOn('recurring_occurrences', ['rule_id', 'due_date'], true),
    ).toBe(true)
  })

  test('recurring_occurrences: composite FKs to rules and transactions, RESTRICT', async () => {
    expect(
      await hasCompositeFk(
        'recurring_occurrences',
        ['rule_id', 'user_id'],
        'recurring_rules',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
    expect(
      await hasCompositeFk(
        'recurring_occurrences',
        ['transaction_id', 'user_id'],
        'transactions',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
  })

  test('recurring_occurrences: (user_id, due_date) index for the projection', async () => {
    expect(
      await hasIndexOn('recurring_occurrences', ['user_id', 'due_date'], false),
    ).toBe(true)
  })

  test('transactions: recurring FKs RESTRICT + unique occurrence + rule index', async () => {
    expect(
      await hasCompositeFk(
        'transactions',
        ['recurring_rule_id', 'user_id'],
        'recurring_rules',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
    expect(
      await hasCompositeFk(
        'transactions',
        ['recurring_occurrence_id', 'user_id'],
        'recurring_occurrences',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
    // At most one transaction per ledger row; multiple NULLs (manual rows) allowed.
    expect(
      await hasIndexOn('transactions', ['recurring_occurrence_id'], true),
    ).toBe(true)
    expect(
      await hasIndexOn('transactions', ['user_id', 'recurring_rule_id'], false),
    ).toBe(true)
  })
})

describe('schema guard: budgets and goals (Phase 6, tasks 6.1/6.3)', () => {
  test('budgets: category composite FK RESTRICT + month uniqueness', async () => {
    expect(
      await hasCompositeFk(
        'budgets',
        ['category_id', 'user_id'],
        'categories',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
    // setBudget's upsert key: one row per (user, category, month).
    expect(
      await hasIndexOn(
        'budgets',
        ['user_id', 'category_id', 'effective_from'],
        true,
      ),
    ).toBe(true)
  })

  test('budgets: amount positive + effective_from is a month start', async () => {
    const checks = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'c'
         AND conrelid = '"${schemaName}"."budgets"'::regclass`,
    )
    const names = checks.rows.map((row) => row.conname)
    expect(names).toContain('budgets_amount_minor_positive_check')
    expect(names).toContain('budgets_effective_from_month_start_check')
  })

  test('savings_goals: target positive check', async () => {
    const checks = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'c'
         AND conrelid = '"${schemaName}"."savings_goals"'::regclass`,
    )
    expect(checks.rows.map((row) => row.conname)).toContain(
      'savings_goals_target_minor_positive_check',
    )
  })

  test('goal_entries: goal composite FK RESTRICT, signed amounts, goal index', async () => {
    expect(
      await hasCompositeFk(
        'goal_entries',
        ['goal_id', 'user_id'],
        'savings_goals',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
    expect(
      await hasIndexOn('goal_entries', ['user_id', 'goal_id'], false),
    ).toBe(true)
    const checks = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'c'
         AND conrelid = '"${schemaName}"."goal_entries"'::regclass`,
    )
    expect(checks.rows.map((row) => row.conname)).toContain(
      'goal_entries_amount_minor_nonzero_check',
    )
  })
})

describe('schema guard: net worth (Phase 7, task 7.1)', () => {
  test('net_worth_snapshots: account composite FK RESTRICT + upsert key', async () => {
    expect(
      await hasCompositeFk(
        'net_worth_snapshots',
        ['account_id', 'user_id'],
        'net_worth_accounts',
        ['id', 'user_id'],
        'r',
      ),
    ).toBe(true)
    // The AC10.2 upsert key: one snapshot per (user, account, day) —
    // re-saving a date overwrites instead of adding a row.
    expect(
      await hasIndexOn(
        'net_worth_snapshots',
        ['user_id', 'account_id', 'as_of_date'],
        true,
      ),
    ).toBe(true)
    // The as-of reads: latest snapshot ≤ a date, per account.
    expect(
      await hasIndexOn('net_worth_snapshots', ['user_id', 'as_of_date'], false),
    ).toBe(true)
  })

  test('net_worth_snapshots: signed balance stays in the safe-integer range', async () => {
    const checks = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'c'
         AND conrelid = '"${schemaName}"."net_worth_snapshots"'::regclass`,
    )
    expect(checks.rows.map((row) => row.conname)).toContain(
      'net_worth_snapshots_balance_minor_range_check',
    )
    // Postgres normalises BETWEEN into >=/<= with quoted bigint literals;
    // both bounds must carry the ADR-0005 exact ceiling (±9e15).
    const def = await pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE contype = 'c'
         AND conrelid = '"${schemaName}"."net_worth_snapshots"'::regclass
         AND conname = 'net_worth_snapshots_balance_minor_range_check'`,
    )
    expect(def.rows[0]?.def).toContain("'-9000000000000000'::bigint")
    expect(def.rows[0]?.def).toContain("'9000000000000000'::bigint")
  })

  test('net_worth_accounts: name/notes length checks and the enums exist', async () => {
    const checks = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'c'
         AND conrelid = '"${schemaName}"."net_worth_accounts"'::regclass`,
    )
    const names = checks.rows.map((row) => row.conname)
    expect(names).toContain('net_worth_accounts_name_length_check')
    expect(names).toContain('net_worth_accounts_notes_length_check')
    const enums = await pool.query<{ enum_name: string }>(
      `SELECT t.typname AS enum_name FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE t.typname IN ('account_type', 'account_kind')
         AND t.typtype = 'e' AND n.nspname = current_schema()`,
    )
    expect(enums.rows.map((row) => row.enum_name).sort()).toEqual([
      'account_kind',
      'account_type',
    ])
  })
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
