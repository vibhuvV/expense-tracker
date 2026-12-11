/**
 * Auth-profile repository — the ONLY place that updates the users row from
 * the profile feature (Architecture §3). One statement, one scope.
 *
 * Why a direct Drizzle update instead of Better Auth's updateUser API
 * (task 4.6 decision): `timeZone` is configured `input: false` in
 * src/server/auth.ts, and Better Auth 1.7.30's update-user handler THROWS
 * "timeZone is not allowed to be set" for such fields (verified in
 * dist/db/schema.mjs parseInputData) — flipping it to `input: true` would
 * let every auth endpoint take the zone from client input unvalidated.
 * The scoped update below keeps the write ownership explicit and
 * user-bound; Better Auth remains the writer of all its own flows
 * (sign-up, sessions, credentials).
 */
import { eq } from 'drizzle-orm'

import { db } from '../../../db/client'
import type { Scope } from '../../../db/owned'
import { users } from '../../../db/schema'

/** The profile projection the client may see. `dateFormat` is the raw
 * column text here; the service narrows it to the DATE_FORMATS tuple at
 * the boundary (the column carries no DB CHECK constraint). */
export interface ProfileRow {
  id: string
  name: string
  email: string
  timeZone: string
  dateFormat: string
}

export interface ProfileChanges {
  name?: string
  timeZone?: string
  dateFormat?: string
  updatedAt: Date
}

/**
 * Updates the scoped user's profile fields in ONE statement and returns the
 * fresh row. `users` has no user_id column, so the scope IS the user row —
 * `id = scope.userId` is the ownership filter (same convention as the
 * recurring repo's users access).
 */
export async function updateProfileById(
  scope: Scope,
  changes: ProfileChanges,
): Promise<ProfileRow | undefined> {
  const [row] = await db
    .update(users)
    .set({
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.timeZone !== undefined ? { timeZone: changes.timeZone } : {}),
      ...(changes.dateFormat !== undefined
        ? { dateFormat: changes.dateFormat }
        : {}),
      updatedAt: changes.updatedAt,
    })
    // The scope IS the user row (see above).
    .where(eq(users.id, scope.userId))
    .returning({
      id: users.id,
      name: users.name,
      email: users.email,
      timeZone: users.timeZone,
      dateFormat: users.dateFormat,
    })
  return row
}
