/**
 * Auth-profile service (task 4.6): business rules for the Settings page's
 * profile update. Framework-free (ADR-0013) — server/functions.ts is the
 * only framework-facing caller.
 *
 * Validation (name 1–80, canonical IANA zone, at least one field) lives in
 * the Zod contract (server/schema.ts), re-checked here only by the
 * authoritative parse; persistence is a single scoped update (see
 * server/repo.ts for why it bypasses Better Auth's updateUser). Sessions
 * load the user row fresh per request (database sessions, cookie cache
 * disabled), so the new time zone reaches sessionMiddleware, the recurring
 * freshness hook and getAppToday on the NEXT request — no invalidation.
 */
import type { Scope } from '../../../db/owned'
import { AppError } from '../../../lib/errors'
import type { ProfileDto } from './schema'
import { updateProfileInput } from './schema'
import * as repo from './repo'
import { parseAuthInput } from './validation'

/** Updates the signed-in user's profile (task 4.6) and returns the fresh row. */
export async function updateProfile(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<ProfileDto> {
  const data = parseAuthInput(updateProfileInput, input)
  const row = await repo.updateProfileById(scope, {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.timeZone !== undefined ? { timeZone: data.timeZone } : {}),
    updatedAt: now,
  })
  if (!row) throw new AppError('NOT_FOUND', 'User not found.')
  return row
}
