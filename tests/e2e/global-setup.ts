import type { FullConfig } from '@playwright/test'

/**
 * Warm the preview server with a REAL page before any test starts.
 *
 * The webServer probe (/api/health) answers as soon as the process listens,
 * but the first page navigations still pay route compilation and SSR
 * warm-up — which, on a loaded machine, exceeds the default test timeout
 * and fails whichever journeys draw the short straw (Phase 6's first run
 * lost three of them to this). Polling a real page here makes the warm-up
 * a one-time, bounded cost instead of a per-worker lottery.
 */
export default async function globalSetup(_config: FullConfig): Promise<void> {
  const use = (_config.projects?.[0]?.use ?? _config.use) as {
    baseURL?: string
  }
  const base = use.baseURL ?? 'http://localhost:3100'
  const deadline = Date.now() + 120_000
  let lastError: unknown = undefined
  while (Date.now() < deadline) {
    try {
      const response = await fetch(new URL('/login', base))
      if (response.ok) return
      lastError = new Error(`GET /login → ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  throw new Error(
    `The preview server never served /login within 120s: ${String(lastError)}`,
  )
}
