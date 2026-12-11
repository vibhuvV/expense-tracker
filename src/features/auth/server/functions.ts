/**
 * Auth-profile server functions (task 4.6) — the client-facing boundary of
 * the Settings page's profile update (Architecture §7). Literal
 * `createServerFn` chains only; the chain attaches the shared
 * `sessionMiddleware` and funnels errors through `runProtected`, exactly
 * like the transactions and recurring features.
 *
 * The inferred input/output types are re-exported here so the UI can keep
 * its allowed import surface (feature server modules other than
 * functions.ts are off-limits to the client, Architecture §3).
 */
import { createServerFn } from '@tanstack/react-start'

import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import type { ProfileDto, UpdateProfileInput } from './schema'
import { updateProfileInput } from './schema'
import { updateProfile as updateProfileService } from './service'
import { authValidator } from './validation'

export type { ProfileDto, UpdateProfileInput }

/** Mutations are always POST (Architecture §7); `now` stays server-side. */
export const updateProfile = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(authValidator(updateProfileInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      updateProfileService(context.scope, data, new Date()),
    ),
  )
