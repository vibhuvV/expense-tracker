import { defineConfig } from 'vite'

// Side-effect import: validates the environment at process boot, so
// `pnpm dev` / `pnpm build` / `pnpm preview` refuse to start when a required
// variable is missing or malformed (src/lib/env throws a named error).
import './src/lib/env'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

const config = defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    nitro({
      rollupConfig: { external: [/^@sentry\//] },
      vercel: { functions: { runtime: 'nodejs26.x' } },
    }),
    tailwindcss(),
    tanstackStart({
      serverFns: {
        // The HTTP suite calls the real category mutation from a preview
        // build. Keep its URL predictable there without pinning production IDs.
        generateFunctionId: ({ filename, functionName }) =>
          process.env.TEST_SERVER_FN_IDS === 'true' &&
          filename.endsWith('/categories/server/functions.ts') &&
          functionName === 'createCategory_createServerFn_handler'
            ? 'test-create-category'
            : undefined,
      },
    }),
    viteReact(),
  ],
})

export default config
