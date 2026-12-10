/**
 * Applies ./drizzle migrations with the Drizzle migrator (ADR-0002).
 * Run with `pnpm db:migrate`. Plain Node 26 runs TypeScript natively, so no
 * tsx loader is involved. A no-op run (nothing to apply) exits 0.
 */
import { existsSync } from 'node:fs'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'

import { env } from '../lib/env.ts'

const pool = new pg.Pool({ connectionString: env.databaseUrl, max: 1 })

try {
  // Fresh repos have no generated migrations yet (first schema lands in
  // Phase 1, task 1.2) — the migrator would fail on the missing journal.
  if (!existsSync('./drizzle/meta/_journal.json')) {
    console.log('db:migrate — no migrations yet, nothing to apply')
  } else {
    await migrate(drizzle(pool), { migrationsFolder: './drizzle' })
    console.log('db:migrate — applied pending migrations')
  }
} finally {
  await pool.end()
}
