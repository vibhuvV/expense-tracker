/**
 * Public runtime configuration for the auth UI (contract agreed with the
 * backend: GET /api/config → { googleEnabled, signupsEnabled }). The Google
 * button (AC1.7) and the sign-ups-closed state (AC1.8) derive from it — never
 * from guessing environment variables, which client code cannot see.
 *
 * Server state, so it lives in TanStack Query under the auth feature's key
 * with one query-options export (the invalidation point if it ever changes).
 * While the query is unsettled — or if the endpoint fails — the hook returns
 * the safe defaults (Google hidden, sign-ups shown): the server enforces both
 * authoritatively, so the worst case is a form the endpoint will refuse.
 */
import { queryOptions, useQuery } from '@tanstack/react-query'
import { z } from 'zod'

const appConfigSchema = z.object({
  googleEnabled: z.boolean(),
  signupsEnabled: z.boolean(),
})

export type AppConfig = z.infer<typeof appConfigSchema>

/** auth feature query keys (one place, per Architecture §7 conventions). */
export const authQueryKeys = {
  appConfig: ['auth', 'app-config'] as const,
}

/** Defaults shown until /api/config answers. */
export const APP_CONFIG_DEFAULTS: AppConfig = {
  googleEnabled: false,
  signupsEnabled: true,
}

async function fetchAppConfig(): Promise<AppConfig> {
  const response = await fetch('/api/config')
  if (!response.ok) {
    throw new Error(`App config unavailable (HTTP ${response.status})`)
  }
  return appConfigSchema.parse(await response.json())
}

export const appConfigQueryOptions = () =>
  queryOptions({
    queryKey: authQueryKeys.appConfig,
    queryFn: fetchAppConfig,
    // Same value for every auth page in a session; restarts change it.
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  })

export function useAppConfig(): AppConfig & { isPending: boolean } {
  const { data, isPending } = useQuery(appConfigQueryOptions())
  if (!data) return { ...APP_CONFIG_DEFAULTS, isPending }
  return { ...data, isPending }
}
