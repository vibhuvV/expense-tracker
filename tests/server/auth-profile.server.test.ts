/**
 * Profile update service against a real PostgreSQL (task 4.6): name and
 * time-zone persistence, the server-side canonical zone check (including
 * the 'Asia/Kolkata' IANA-alias case), validation failures, and the
 * two-user isolation habit.
 *
 * Same connection-substitution seam as every server test file (ADR-0013
 * amendment): the hoisted vi.mock stays the FIRST statement so the
 * repositories bind to this process's schema.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { eq } from 'drizzle-orm'
import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import { users } from '../../src/db/schema'
import { DATE_FORMATS } from '../../src/features/auth/contracts'
import { updateProfile } from '../../src/features/auth/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')

/** Inserts a user row directly (the way Better Auth would). */
async function insertUser(
  email: string,
  name: string,
  timeZone = 'Asia/Kolkata',
): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      name,
      email,
      emailVerified: true,
      timeZone,
    })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

async function userRow(userId: string) {
  const [row] = await db.select().from(users).where(eq(users.id, userId))
  if (!row) throw new Error('user row missing')
  return row
}

/** Runs the promise and hands back the thrown AppError (must exist). */
async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected the call to throw an AppError')
}

let userA = ''
let scopeA: Scope
let userB = ''
let scopeB: Scope

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('profile-a@example.test', 'User A')
  scopeA = { userId: userA }
  userB = await insertUser('profile-b@example.test', 'User B')
  scopeB = { userId: userB }
})

describe('updateProfile (task 4.6)', () => {
  test('updates name and timeZone and returns the fresh row', async () => {
    const dto = await updateProfile(
      scopeA,
      { name: '  AKA User  ', timeZone: 'America/New_York' },
      NOW,
    )
    expect(dto).toEqual({
      id: userA,
      name: 'AKA User', // trimmed
      email: 'profile-a@example.test',
      timeZone: 'America/New_York',
      dateFormat: 'DD_MMM_YYYY', // untouched, the column default
    })
    const row = await userRow(userA)
    expect(row).toMatchObject({
      name: 'AKA User',
      timeZone: 'America/New_York',
    })
    expect(row.updatedAt).toEqual(NOW)
  })

  test('a name-only update keeps the zone; a zone-only update keeps the name', async () => {
    await updateProfile(scopeA, { name: 'Renamed' }, NOW)
    expect(await userRow(userA)).toMatchObject({
      name: 'Renamed',
      timeZone: 'Asia/Kolkata',
    })

    await updateProfile(scopeB, { timeZone: 'Europe/Berlin' }, NOW)
    expect(await userRow(userB)).toMatchObject({
      name: 'User B',
      timeZone: 'Europe/Berlin',
    })
  })

  test("accepts the app's default zone (an IANA alias V8's supportedValuesOf list omits)", async () => {
    const dto = await updateProfile(scopeA, { timeZone: 'Asia/Kolkata' }, NOW)
    expect(dto.timeZone).toBe('Asia/Kolkata')
  })

  test('rejects a zone the runtime does not support, naming the field', async () => {
    const error = await appErrorOf(
      updateProfile(scopeA, { timeZone: 'Mars/Olympus_Mons' }, NOW),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.timeZone).toBeDefined()
    // Nothing was written.
    expect(await userRow(userA)).toMatchObject({ timeZone: 'Asia/Kolkata' })
  })

  test('rejects a blank or over-long name, naming the field', async () => {
    const blank = await appErrorOf(updateProfile(scopeA, { name: '   ' }, NOW))
    expect(blank).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(blank.fieldErrors?.name).toBeDefined()

    const long = await appErrorOf(
      updateProfile(scopeA, { name: 'x'.repeat(81) }, NOW),
    )
    expect(long).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(long.fieldErrors?.name).toBeDefined()
  })

  test('rejects an empty input (at least one field required)', async () => {
    const error = await appErrorOf(updateProfile(scopeA, {}, NOW))
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(await userRow(userA)).toMatchObject({ name: 'User A' })
  })

  test('a second user’s update touches only their own row (ADR-0004)', async () => {
    const dto = await updateProfile(
      scopeB,
      { name: 'Only B', timeZone: 'Europe/Berlin' },
      NOW,
    )
    expect(dto).toMatchObject({ id: userB, name: 'Only B' })
    // A's row is untouched.
    expect(await userRow(userA)).toMatchObject({
      name: 'User A',
      timeZone: 'Asia/Kolkata',
    })
  })
})

describe('updateProfile dateFormat (owner addition)', () => {
  test('accepts each of the four DATE_FORMATS values', async () => {
    for (const format of DATE_FORMATS) {
      const dto = await updateProfile(scopeA, { dateFormat: format }, NOW)
      expect(dto.dateFormat).toBe(format)
      expect(await userRow(userA)).toMatchObject({ dateFormat: format })
    }
  })

  test('rejects a value outside the tuple, naming the field', async () => {
    const error = await appErrorOf(
      updateProfile(scopeA, { dateFormat: 'DD.MM.YYYY' }, NOW),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.dateFormat).toBeDefined()
    // Nothing was written: the stored value stays the column default.
    expect(await userRow(userA)).toMatchObject({ dateFormat: 'DD_MMM_YYYY' })
  })

  test('a dateFormat-only update keeps name/timeZone; they keep dateFormat', async () => {
    await updateProfile(scopeA, { dateFormat: 'YYYY-MM-DD' }, NOW)
    expect(await userRow(userA)).toMatchObject({
      name: 'User A',
      timeZone: 'Asia/Kolkata',
      dateFormat: 'YYYY-MM-DD',
    })

    // A later name-only update must not disturb the stored format.
    await updateProfile(scopeA, { name: 'Renamed' }, NOW)
    expect(await userRow(userA)).toMatchObject({
      name: 'Renamed',
      timeZone: 'Asia/Kolkata',
      dateFormat: 'YYYY-MM-DD',
    })
  })

  test('a fresh user row gets the column default DD_MMM_YYYY', async () => {
    // insertUser writes no date_format, exactly like a Better Auth sign-up:
    // the column default is the authoritative initial value.
    const fresh = await insertUser('profile-fresh@example.test', 'Fresh User')
    expect(await userRow(fresh)).toMatchObject({ dateFormat: 'DD_MMM_YYYY' })
  })

  test('rejects an empty input even when dateFormat is the only known field', async () => {
    // Unknown keys are rejected by strictObject; nothing valid means no update.
    const unknown = await appErrorOf(
      updateProfile(scopeA, { dateStyle: 'long' }, NOW),
    )
    expect(unknown).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(await userRow(userA)).toMatchObject({ dateFormat: 'DD_MMM_YYYY' })
  })
})
