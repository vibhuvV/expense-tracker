/**
 * The migration runner (src/db/run-migrations.ts) against a real PostgreSQL:
 * one transaction per migration file, so the 0013 enum value commits before
 * 0014 uses it, and a failing file leaves no half-applied schema behind.
 *
 * Each case owns a throwaway schema in expense_tracker_test (created and
 * dropped here) and its own pool pinned to it through search_path — the same
 * mechanics as tests/helpers/db.ts, without touching the process schema.
 */
import { randomBytes } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { drizzle } from 'drizzle-orm/node-postgres'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import pg from 'pg'

import { migrate } from '../../src/db/run-migrations'
import { testDatabaseUrl } from '../helpers/db'

const MIGRATIONS = './drizzle'
/** Unique per process, plain identifiers (asserted by the regex below). */
const SUITE = `mig_${process.pid}_${randomBytes(4).toString('hex')}`
const FRESH = `${SUITE}_fresh`
const POPULATED = `${SUITE}_populated`
const RETRIED = `${SUITE}_retried`
for (const name of [SUITE, FRESH, POPULATED, RETRIED]) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe schema name generated: ${name}`)
  }
}

function poolFor(schema: string): pg.Pool {
  return new pg.Pool({
    connectionString: testDatabaseUrl,
    max: 1,
    options: `-c search_path=${schema},public`,
  })
}

const pools: pg.Pool[] = []
let scratchDir = ''

/** A pool pinned to a NEW empty schema in the test database. */
async function freshSchema(name: string): Promise<pg.Pool> {
  const pool = poolFor(name)
  pools.push(pool)
  const guard = await pool.query<{ db: string }>(
    'SELECT current_database() AS db',
  )
  if (guard.rows[0]?.db !== 'expense_tracker_test') {
    throw new Error(
      `Migration tests must run against expense_tracker_test, got "${guard.rows[0]?.db}".`,
    )
  }
  await pool.query(`CREATE SCHEMA ${name}`)
  return pool
}

async function ledgerOf(pool: pg.Pool, schema: string) {
  const { rows } = await pool.query<{ hash: string; created_at: unknown }>(
    `select hash, created_at from "${schema}".__drizzle_migrations order by id`,
  )
  return rows.map((row) => ({
    hash: row.hash,
    created_at: String(row.created_at),
  }))
}

/** The columns migration 0014 adds — present only once the head is reached. */
async function paymentColumns(pool: pg.Pool, schema: string) {
  const { rows } = await pool.query<{ column_name: string }>(
    `select column_name from information_schema.columns
     where table_schema = $1 and table_name = 'transactions'
       and column_name in ('payment_method', 'card_id', 'is_refund')
     order by column_name`,
    [schema],
  )
  return rows.map((row) => row.column_name)
}

const PAYMENT_COLUMNS = ['card_id', 'is_refund', 'payment_method']

afterAll(async () => {
  // Drop the schemas before their pools go away, then close every pool.
  for (const name of [FRESH, POPULATED, RETRIED]) {
    const pool = poolFor(name)
    await pool.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`)
    await pool.end()
  }
  await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)))
  if (scratchDir) await rm(scratchDir, { recursive: true, force: true })
})

describe('migrate', () => {
  test('a fresh schema migrates to head, one real transaction per file', async () => {
    const pool = await freshSchema(FRESH)
    const files = readMigrationFiles({ migrationsFolder: MIGRATIONS })
    const config = { migrationsFolder: MIGRATIONS, migrationsSchema: FRESH }

    // Trace the statements the runner really sends (the pool's clients), so
    // the transaction boundaries are proven rather than inferred.
    const statements: string[] = []
    const originalQuery = pg.Client.prototype.query
    pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
      const first = args[0] as { text?: string } | string
      statements.push(typeof first === 'string' ? first : (first.text ?? ''))
      return (originalQuery as (...query: unknown[]) => unknown).apply(
        this,
        args,
      ) as never
    }
    try {
      await migrate(drizzle(pool), config)
    } finally {
      pg.Client.prototype.query = originalQuery
    }

    // One BEGIN and one COMMIT per file — a real transaction each, none
    // nested, none rolled back.
    const commands = statements.map((text) => text.trim().toLowerCase())
    expect(files.length).toBeGreaterThan(14)
    expect(commands.filter((text) => text === 'begin')).toHaveLength(
      files.length,
    )
    expect(commands.filter((text) => text === 'commit')).toHaveLength(
      files.length,
    )
    expect(commands).not.toContain('rollback')
    // The enum addition (0013) COMMITS before the first statement of 0014:
    // PostgreSQL forbids using a new enum value inside the transaction that
    // added it, so the two files must never share one.
    const enumAdded = statements.findIndex((text) => text.includes('ADD VALUE'))
    const nextFile = statements.findIndex((text) =>
      text.includes('ALTER COLUMN "category_id" DROP NOT NULL'),
    )
    expect(enumAdded).toBeGreaterThan(-1)
    expect(nextFile).toBeGreaterThan(enumAdded)
    expect(commands.slice(enumAdded + 1, nextFile)).toContain('commit')

    // Every file is recorded with its exact hash and journal timestamp, in
    // order, and the schema is at head.
    expect(await ledgerOf(pool, FRESH)).toEqual(
      files.map((file) => ({
        hash: file.hash,
        created_at: String(file.folderMillis),
      })),
    )
    expect(await paymentColumns(pool, FRESH)).toEqual(PAYMENT_COLUMNS)
    const labels = await pool.query<{ enumlabel: string }>(
      `select e.enumlabel from pg_enum e
       join pg_type t on t.oid = e.enumtypid
       join pg_namespace n on n.oid = t.typnamespace
       where n.nspname = $1 and t.typname = 'transaction_kind'
       order by e.enumsortorder`,
      [FRESH],
    )
    expect(labels.rows.map((row) => row.enumlabel)).toEqual([
      'expense',
      'income',
      'transfer',
    ])
    const checks = await pool.query<{ conname: string }>(
      `select c.conname from pg_constraint c
       join pg_class r on r.oid = c.conrelid
       join pg_namespace n on n.oid = r.relnamespace
       where n.nspname = $1 and c.conname = $2`,
      [FRESH, 'transactions_payment_check'],
    )
    expect(checks.rows.map((row) => row.conname)).toEqual([
      'transactions_payment_check',
    ])

    // BUD-01 (task 4.2): the budgets period columns exist at head with the
    // migration's types, defaults and nullability, and the new enum and
    // checks landed beside the existing ones.
    const periodColumns = await pool.query<{
      column_name: string
      data_type: string
      udt_name: string
      is_nullable: string
      column_default: string | null
    }>(
      `select column_name, data_type, udt_name, is_nullable, column_default
       from information_schema.columns
       where table_schema = $1 and table_name = 'budgets'
         and column_name in ('period_kind', 'opening_carry_minor', 'carry_cap_minor')
       order by column_name`,
      [FRESH],
    )
    expect(periodColumns.rows).toEqual([
      {
        column_name: 'carry_cap_minor',
        data_type: 'bigint',
        udt_name: 'int8',
        is_nullable: 'YES',
        column_default: null,
      },
      {
        column_name: 'opening_carry_minor',
        data_type: 'bigint',
        udt_name: 'int8',
        is_nullable: 'NO',
        column_default: '0',
      },
      {
        column_name: 'period_kind',
        data_type: 'USER-DEFINED',
        udt_name: 'budget_period_kind',
        is_nullable: 'NO',
        column_default: `'monthly'::budget_period_kind`,
      },
    ])
    const kindLabels = await pool.query<{ enumlabel: string }>(
      `select e.enumlabel from pg_enum e
       join pg_type t on t.oid = e.enumtypid
       join pg_namespace n on n.oid = t.typnamespace
       where n.nspname = $1 and t.typname = 'budget_period_kind'
       order by e.enumsortorder`,
      [FRESH],
    )
    expect(kindLabels.rows.map((row) => row.enumlabel)).toEqual([
      'monthly',
      'rollover',
      'annual',
    ])
    const budgetChecks = await pool.query<{ conname: string }>(
      `select c.conname from pg_constraint c
       join pg_class r on r.oid = c.conrelid
       join pg_namespace n on n.oid = r.relnamespace
       where n.nspname = $1 and r.relname = 'budgets' and c.contype = 'c'
       order by c.conname`,
      [FRESH],
    )
    expect(budgetChecks.rows.map((row) => row.conname)).toEqual([
      'budgets_amount_minor_positive_check',
      'budgets_carry_cap_minor_positive_check',
      'budgets_carry_only_on_rollover_check',
      'budgets_effective_from_month_start_check',
      'budgets_opening_carry_minor_nonnegative_check',
    ])

    // The checks bite: a default (monthly) row is fine, carry settings on
    // a non-rollover row or out-of-range values are rejected at the
    // database level, and a rollover row keeps its explicit opening and cap.
    await pool.query(`
      insert into users (id, name, email) values ('u', 'Example', 'example@example.test');
      insert into categories (id, user_id, name, kind, icon, color)
        values ('c', 'u', 'Food', 'expense', 'tag', '#334455');
      insert into budgets (id, user_id, category_id, amount_minor, currency, effective_from)
        values ('budget-monthly', 'u', 'c', 12345, 'INR', '2026-01-01');
    `)
    await expect(
      pool.query(
        `insert into budgets (id, user_id, category_id, amount_minor, currency, effective_from, period_kind, opening_carry_minor)
         values ('budget-bad-open', 'u', 'c', 1, 'INR', '2026-02-01', 'monthly', 100)`,
      ),
    ).rejects.toThrow(/carry_only_on_rollover_check/)
    await expect(
      pool.query(
        `insert into budgets (id, user_id, category_id, amount_minor, currency, effective_from, period_kind, carry_cap_minor)
         values ('budget-bad-cap', 'u', 'c', 1, 'INR', '2026-03-01', 'monthly', 5000)`,
      ),
    ).rejects.toThrow(/carry_only_on_rollover_check/)
    await expect(
      pool.query(
        `insert into budgets (id, user_id, category_id, amount_minor, currency, effective_from, period_kind, carry_cap_minor)
         values ('budget-zero-cap', 'u', 'c', 1, 'INR', '2026-04-01', 'rollover', 0)`,
      ),
    ).rejects.toThrow(/carry_cap_minor_positive_check/)
    await expect(
      pool.query(
        `insert into budgets (id, user_id, category_id, amount_minor, currency, effective_from, period_kind, opening_carry_minor)
         values ('budget-negative-open', 'u', 'c', 1, 'INR', '2026-05-01', 'rollover', -1)`,
      ),
    ).rejects.toThrow(/opening_carry_minor_nonnegative_check/)
    await pool.query(
      `insert into budgets (id, user_id, category_id, amount_minor, currency, effective_from, period_kind, opening_carry_minor, carry_cap_minor)
       values ('budget-rollover', 'u', 'c', 5000, 'INR', '2026-06-01', 'rollover', 10000, 20000)`,
    )
    const rollover = await pool.query<{
      period_kind: string
      opening_carry_minor: string
      carry_cap_minor: string | null
    }>(
      `select period_kind,
              opening_carry_minor::text as opening_carry_minor,
              carry_cap_minor::text as carry_cap_minor
       from budgets where id = 'budget-rollover'`,
    )
    expect(rollover.rows).toEqual([
      {
        period_kind: 'rollover',
        opening_carry_minor: '10000',
        carry_cap_minor: '20000',
      },
    ])

    // A second run is a no-op: nothing pending, nothing re-recorded.
    await migrate(drizzle(pool), config)
    expect(await ledgerOf(pool, FRESH)).toHaveLength(files.length)
  })

  test('upgrading populated 0012 preserves transactions, revisions and spending', async () => {
    const pool = await freshSchema(POPULATED)
    const folder = await mkdtemp(path.join(tmpdir(), 'expense-tracker-0012-'))
    try {
      await cp(MIGRATIONS, folder, { recursive: true })
      const journalPath = path.join(folder, 'meta', '_journal.json')
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
        entries: Array<{ idx: number }>
      }
      await writeFile(
        journalPath,
        JSON.stringify({
          ...journal,
          entries: journal.entries.filter((entry) => entry.idx <= 12),
        }),
      )
      const config = { migrationsFolder: folder, migrationsSchema: POPULATED }
      await migrate(drizzle(pool), config)
      await pool.query(`
        insert into users (id, name, email) values ('u', 'Example', 'example@example.test');
        insert into categories (id, user_id, name, kind, icon, color)
          values ('c', 'u', 'Food', 'expense', 'tag', '#334455');
        insert into transactions (id, user_id, kind, amount_minor, currency, date, category_id)
          values ('t', 'u', 'expense', 12345, 'INR', '2026-12-01', 'c');
        insert into entity_revisions (id, user_id, entity_type, entity_id, action, diff)
          values ('r', 'u', 'transaction', 't', 'create', '{"amountMinor":{"before":null,"after":12345}}');
        -- BUD-01: a pre-existing budget row must survive the head migration
        -- with its values and read as monthly afterwards (AC: existing
        -- monthly budgets are unchanged by the migration).
        insert into budgets (id, user_id, category_id, amount_minor, currency, effective_from)
          values ('budget-1', 'u', 'c', 12345, 'INR', '2026-12-01');
      `)
      const transactionRows =
        'select id, user_id, kind, amount_minor, currency, date, category_id, updated_at from transactions order by id'
      const revisionRows = 'select * from entity_revisions order by id'
      const spending =
        "select sum(amount_minor)::text as total from transactions where kind = 'expense' and deleted_at is null"
      const before = await pool.query(transactionRows)
      const revisions = await pool.query(revisionRows)
      const totals = await pool.query(spending)

      await migrate(drizzle(pool), { ...config, migrationsFolder: MIGRATIONS })

      expect((await pool.query(transactionRows)).rows).toEqual(before.rows)
      expect((await pool.query(revisionRows)).rows).toEqual(revisions.rows)
      expect((await pool.query(spending)).rows).toEqual(totals.rows)
      expect(
        (
          await pool.query(
            'select payment_method, card_id, is_refund from transactions',
          )
        ).rows,
      ).toEqual([{ payment_method: null, card_id: null, is_refund: false }])
      // BUD-01: the pre-existing budget row keeps its values and reads as
      // monthly with an empty carry — the defaults, applied row by row.
      expect(
        (
          await pool.query<{
            id: string
            amount_minor: string
            period_kind: string
            opening_carry_minor: string
            carry_cap_minor: string | null
          }>(
            `select id, amount_minor::text as amount_minor, period_kind,
                    opening_carry_minor::text as opening_carry_minor,
                    carry_cap_minor::text as carry_cap_minor
             from budgets order by id`,
          )
        ).rows,
      ).toEqual([
        {
          id: 'budget-1',
          amount_minor: '12345',
          period_kind: 'monthly',
          opening_carry_minor: '0',
          carry_cap_minor: null,
        },
      ])
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  test('a failing migration leaves the schema unchanged, so a retry succeeds', async () => {
    const pool = await freshSchema(RETRIED)
    // A private copy of the migrations plus one more file that creates a
    // table and then fails on its second statement.
    scratchDir = await mkdtemp(
      path.join(tmpdir(), 'expense-tracker-migrations-'),
    )
    await cp(MIGRATIONS, scratchDir, { recursive: true })
    const journalPath = path.join(scratchDir, 'meta', '_journal.json')
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      entries: Array<{
        idx: number
        version: string
        when: number
        tag: string
        breakpoints: boolean
      }>
    }
    const last = journal.entries.at(-1)
    if (!last) throw new Error('the journal has no entries')
    const probe = path.join(scratchDir, '0015_migration_probe.sql')
    const BREAKING = [
      'CREATE TABLE "migration_probe" ("id" text PRIMARY KEY NOT NULL);',
      'INSERT INTO "no_such_table" VALUES (1);',
    ].join('--> statement-breakpoint\n')
    await writeFile(probe, BREAKING)
    await writeFile(
      journalPath,
      JSON.stringify(
        {
          ...journal,
          entries: [
            ...journal.entries,
            {
              idx: last.idx + 1,
              version: '7',
              when: last.when + 1000,
              tag: '0015_migration_probe',
              breakpoints: true,
            },
          ],
        },
        null,
        2,
      ),
    )
    const config = { migrationsFolder: scratchDir, migrationsSchema: RETRIED }

    await expect(migrate(drizzle(pool), config)).rejects.toThrow(
      /no_such_table/,
    )

    // Everything before the broken file committed, file by file; the broken
    // file is not recorded and its first statement was rolled back with it.
    const applied = await ledgerOf(pool, RETRIED)
    expect(applied).toHaveLength(journal.entries.length)
    expect(applied.at(-1)?.created_at).toBe(String(last.when))
    expect(await paymentColumns(pool, RETRIED)).toEqual(PAYMENT_COLUMNS)
    const rolledBack = await pool.query<{ probe: string | null }>(
      `select to_regclass('"${RETRIED}".migration_probe') as probe`,
    )
    expect(rolledBack.rows[0]?.probe).toBeNull()

    // The operator fixes the file; the same command resumes from it.
    await writeFile(
      probe,
      'CREATE TABLE "migration_probe" ("id" text PRIMARY KEY NOT NULL);',
    )
    await migrate(drizzle(pool), config)
    expect(await ledgerOf(pool, RETRIED)).toHaveLength(
      journal.entries.length + 1,
    )
    const created = await pool.query<{ probe: string | null }>(
      `select to_regclass('"${RETRIED}".migration_probe') as probe`,
    )
    expect(created.rows[0]?.probe).toBe('migration_probe')
    // And once more: nothing left to apply.
    await migrate(drizzle(pool), config)
    expect(await ledgerOf(pool, RETRIED)).toHaveLength(
      journal.entries.length + 1,
    )
  })
})
