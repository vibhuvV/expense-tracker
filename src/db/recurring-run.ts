/**
 * Dev runner for the recurring materialiser — `pnpm recurring:run` (task 4.3,
 * ADR-0008). EXACTLY the production cron code path: materialise every user
 * that has an active rule, one user scope at a time. Dev-only: refuses under
 * NODE_ENV=production, where POST /api/cron/recurring takes over.
 *
 * Loaded through src/db/seed-loader.mjs so the application graph's
 * extensionless imports resolve under plain Node (same mechanics as
 * `pnpm db:seed`). Safe to re-run any time — the ledger makes the
 * materialiser idempotent; the second run reports "0 created".
 */
import { materializeForAllUsers } from '../features/recurring/server/materialize.ts'
import { pool } from './client.ts'

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    console.error(
      'recurring:run is a dev tool — refusing to run with NODE_ENV=production (use POST /api/cron/recurring).',
    )
    process.exit(1)
  }
  const startedAt = Date.now()
  const result = await materializeForAllUsers(new Date())
  console.log(
    'recurring:run — ' +
      `${result.usersProcessed} user(s) with active rules · ` +
      `${result.transactionsCreated} transaction(s) created · ` +
      `${result.failedRules} failed rule(s) · ` +
      `${result.usersFailed} failed user(s)`,
  )
  console.log(`  duration: ${Date.now() - startedAt}ms`)
}

try {
  await main()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`recurring:run failed: ${message}`)
  process.exitCode = 1
} finally {
  await pool.end()
}
