import { sql } from 'drizzle-orm'
import { readMigrationFiles, type MigrationConfig } from 'drizzle-orm/migrator'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

/**
 * Keep Drizzle's journal and ledger format. Each file gets its own transaction
 * because PostgreSQL requires the new enum value in 0013 to commit before
 * the check constraints in 0014 can use it.
 */
export async function migrate(
  db: NodePgDatabase,
  config: MigrationConfig,
): Promise<void> {
  const files = readMigrationFiles(config)
  const schema = config.migrationsSchema ?? 'drizzle'
  const table = config.migrationsTable ?? '__drizzle_migrations'
  const ledger = sql`${sql.identifier(schema)}.${sql.identifier(table)}`
  const lockKey = JSON.stringify([schema, table])

  for (const file of files) {
    await db.transaction(async (tx) => {
      // Check the ledger after obtaining the lock so simultaneous releases
      // cannot both apply the same file.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 0))`,
      )
      await tx.execute(
        sql`create schema if not exists ${sql.identifier(schema)}`,
      )
      await tx.execute(sql`
        create table if not exists ${ledger} (
          id serial primary key,
          hash text not null,
          created_at bigint
        )
      `)
      const { rows } = await tx.execute<{ created_at: string }>(sql`
        select created_at from ${ledger} order by created_at desc limit 1
      `)
      const latest = rows[0]
      if (latest && Number(latest.created_at) >= file.folderMillis) return

      for (const statement of file.sql) {
        await tx.execute(sql.raw(statement))
      }
      await tx.execute(sql`
        insert into ${ledger} (hash, created_at) values (${file.hash}, ${file.folderMillis})
      `)
    })
  }
}
