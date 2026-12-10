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
    nitro({ rollupConfig: { external: [/^@sentry\//] } }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
