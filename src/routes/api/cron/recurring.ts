/**
 * POST /api/cron/recurring — the optional daily materialiser trigger
 * (ADR-0008, Architecture §6/§7). No session: the caller presents
 * CRON_SECRET as a bearer token. The route is DISABLED (404) while the
 * secret is unset; a wrong or missing token is 401. Users are materialised
 * ONE SCOPE AT A TIME — the only cross-user fact this handler touches is the
 * id-only user list (Architecture §6). The JSON summary carries counts, no
 * per-user PII.
 *
 * Server-route imports stay DYNAMIC inside the handler so nothing server-only
 * can leak into a client graph through the route module.
 */
import { createFileRoute } from '@tanstack/react-router'

const NO_STORE = { 'cache-control': 'no-store' } as const

/** Extracts the bearer token, or null when the header is absent/malformed. */
function bearerToken(header: string | null): string | null {
  if (!header?.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length).trim()
  return token === '' ? null : token
}

/**
 * Constant-time secret comparison: both sides are SHA-256 digests, so
 * length differences cannot leak through timingSafeEqual either.
 */
async function secretMatches(
  presented: string,
  expected: string,
): Promise<boolean> {
  const { createHash, timingSafeEqual } = await import('node:crypto')
  const left = createHash('sha256').update(presented).digest()
  const right = createHash('sha256').update(expected).digest()
  return timingSafeEqual(left, right)
}

export const Route = createFileRoute('/api/cron/recurring')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { env } = await import('../../../lib/env')
        if (!env.cronSecret) {
          return Response.json(
            { error: 'Not found' },
            {
              status: 404,
              headers: NO_STORE,
            },
          )
        }
        const token = bearerToken(request.headers.get('authorization'))
        if (!token || !(await secretMatches(token, env.cronSecret))) {
          return Response.json(
            { error: 'Unauthorized' },
            {
              status: 401,
              headers: NO_STORE,
            },
          )
        }
        try {
          const { materializeForAllUsers } =
            await import('../../../features/recurring/server/materialize')
          const summary = await materializeForAllUsers(new Date())
          return Response.json(summary, { headers: NO_STORE })
        } catch (error) {
          // Details stay in the log (class only); the response is generic.
          const { logger } = await import('../../../lib/logger')
          logger.error('recurring cron run failed', {
            errorClass: error instanceof Error ? error.name : 'Unknown',
          })
          return Response.json(
            { error: 'Internal error' },
            {
              status: 500,
              headers: NO_STORE,
            },
          )
        }
      },
    },
  },
})
