import { defineConfig } from 'drizzle-kit'

import { env } from './src/lib/env'

// Drizzle v0 syntax (ADR-0002). Schema files arrive in Phase 1; `pnpm
// db:generate` reads ./src/db/schema, `pnpm db:migrate` applies ./drizzle.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema',
  out: './drizzle',
  dbCredentials: {
    url: env.databaseUrl,
  },
})
