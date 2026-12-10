import { createFileRoute } from '@tanstack/react-router'

/**
 * Liveness probe — the only anonymous server route (Architecture §7).
 *
 * Deliberately NO database probe in Phase 0: the dev server must start and
 * serve without Docker running. Adding a db ping here is a Phase 9
 * hardening question (it turns this route into a readiness probe, which
 * changes what depends on it).
 */
export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: () =>
        new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
    },
  },
})
