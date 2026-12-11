import { createFileRoute } from '@tanstack/react-router'

import { env } from '../../lib/env'

/**
 * Public, non-sensitive feature flags for the login page (Phase 1): which
 * sign-in buttons to render (Google) and whether self-serve sign-up is
 * open. Anonymous — no session, no secrets: it exposes only what the UI
 * may already show the world.
 *
 * This is a server ROUTE, deliberately not a server function: routes work
 * in production previews regardless of BACKLOG #23 (the server-function
 * registry is empty in nitro production builds), so the login page renders
 * correctly before that issue is resolved.
 *
 * Both flags derive from the validated environment (src/lib/env.ts):
 * Google is enabled only when BOTH client id and client secret are set;
 * sign-ups follow SIGNUPS_ENABLED (default true).
 */
export const Route = createFileRoute('/api/config')({
  server: {
    handlers: {
      GET: () =>
        new Response(
          JSON.stringify({
            googleEnabled: Boolean(
              env.googleClientId && env.googleClientSecret,
            ),
            signupsEnabled: env.signupsEnabled,
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
            },
          },
        ),
    },
  },
})
