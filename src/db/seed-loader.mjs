/**
 * Module-resolve hook for `pnpm db:seed` (dev tooling, not app runtime).
 *
 * Plain Node (the runner style of db:migrate) resolves imports strictly —
 * no extension guessing and no bundler fallback. The application graph
 * (src/db/client.ts, the schema files, the feature repositories) uses the
 * Vite/bundler style: extensionless relative imports. This hook retries a
 * failed relative or `#/`-alias resolution with `.ts` appended so the seed
 * script can reuse the real schema and repositories under plain Node.
 * Bare package specifiers (drizzle-orm, pg, zod) are never retried.
 *
 * Node 26 `registerHooks` runs synchronously in-thread; type stripping of
 * the loaded .ts files happens in the default loader (stable since Node 25).
 */
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      const retryable = specifier.startsWith('.') || specifier.startsWith('#/')
      const code = error && typeof error === 'object' ? error.code : undefined
      if (
        !retryable ||
        (code !== 'ERR_MODULE_NOT_FOUND' &&
          code !== 'ERR_UNSUPPORTED_DIR_IMPORT')
      ) {
        throw error
      }
      if (code === 'ERR_UNSUPPORTED_DIR_IMPORT') {
        // Bundler-style directory import ("./schema" → ./schema/index.ts).
        return nextResolve(`${specifier}/index.ts`, context)
      }
      return nextResolve(`${specifier}.ts`, context)
    }
  },
})
