/**
 * Server-only PostgreSQL pool + Drizzle instance (ADR-0002).
 *
 * SERVER-ONLY by convention: client code must never import this module — it
 * opens real sockets and would leak the connection string (lint ban lands in
 * task 0.8).
 *
 * Exactly ONE pool per process. Vite dev re-executes modules on HMR, so the
 * pool is cached on globalThis in non-production to avoid draining sockets.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'

import { env } from '../lib/env'
import * as schema from './schema/index'

// Money is integer paise carried as bigint in PostgreSQL but `number` in
// TypeScript (ADR-0005): never a JS bigint. Parse int8 at the driver boundary
// and fail loudly instead of silently losing precision above 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, (value: string) => {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`bigint value outside the safe integer range: ${value}`)
  }
  return parsed
})

const globalForDb = globalThis as typeof globalThis & {
  __expenseTrackerPool?: pg.Pool
}

export const pool: pg.Pool =
  globalForDb.__expenseTrackerPool ??
  new pg.Pool({
    connectionString: env.databaseUrl,
    max: 10,
  })

if (process.env.NODE_ENV !== 'production') {
  globalForDb.__expenseTrackerPool = pool
}

// The schema object lets `db.query.<table>` work and is how Better Auth's
// Drizzle adapter resolves its tables (src/server/auth.ts).
export const db = drizzle(pool, { schema })
