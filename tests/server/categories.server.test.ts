/**
 * Categories service against a real PostgreSQL (tasks 1.7 and 2.3):
 * the 18-seed contract (AC1.9, AC2.1, AC2.7), add-category validation and
 * uniqueness (AC2.2), Phase 2 mutations, and two-user isolation (ADR-0004).
 *
 * The connection-substitution seam (ADR-0013 amendment) binds the service's
 * repositories to this process's schema: the hoisted mock must stay the FIRST
 * statement so no sibling file in the shared fork can cache the real client
 * (which points at the dev database) before this file loads.
 *
 * NOTE (verified against vitest 5.1.2): the factory must read the helpers'
 * exports as PROPERTIES after the dynamic import — destructuring `{ pool, db:
 * testDb }` inside the factory reads the bindings while the helpers module is
 * still mid-evaluation and yields `db: undefined`.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement: vitest hoists it above every import
// and the real client (dev database) must never load. ADR-0013 amendment.
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import { eq, sql } from 'drizzle-orm'

import type { Scope } from '../../src/db/owned'
import { db } from '../../src/db/client'
import { categories, recurringRules, users } from '../../src/db/schema'
import type { CategoryKind } from '../../src/features/categories/schema'
import * as categoryRepo from '../../src/features/categories/server/repo'
import {
  cancelRule,
  createRule,
} from '../../src/features/recurring/server/service'
import {
  removeBudget,
  setBudget,
} from '../../src/features/budgets/server/service'
import { createTransaction } from '../../src/features/transactions/server/service'
import { AppError } from '../../src/lib/errors'
import {
  archiveCategory,
  createCategory,
  deleteCategory,
  listCategories,
  reorderCategories,
  seedUserDefaults,
  unarchiveCategory,
  updateCategory,
} from '../../src/features/categories/server/service'
import { setupTestDb, truncateAll } from '../helpers/db'

/**
 * Fixed instant for every `now` the service takes (never the wall clock).
 * Timestamps must come back as exactly this ISO string.
 */
const NOW = new Date('2026-06-15T10:30:00.000Z')
const EDITED_AT = new Date('2026-06-16T10:30:00.000Z')
const RESTORED_AT = new Date('2026-06-17T10:30:00.000Z')

/** The 18 seed names verbatim from AC2.1 / the ADR-0009 appendix. */
const SEED_EXPENSE_NAMES = [
  'Food & Dining',
  'Groceries',
  'Rent',
  'Transport',
  'Utilities',
  'Shopping',
  'Health',
  'Entertainment',
  'Subscriptions',
  'Investments/SIP',
  'Education',
  'Travel',
  'Other',
] as const
const SEED_INCOME_NAMES = [
  'Salary',
  'Freelance',
  'Interest/Dividends',
  'Gifts',
  'Other',
] as const

const COLOR_HEX = /^#[0-9a-f]{6}$/

/** Inserts a user row directly (the way Better Auth would); verified email. */
async function insertUser(email: string, name: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ id: crypto.randomUUID(), name, email, emailVerified: true })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${email}`)
  return row.id
}

/** Creates a category through the service and returns its DTO. */
function create(scope: Scope, input: Record<string, unknown>) {
  return createCategory(scope, input, NOW)
}

function addCategory(
  scope: Scope,
  name: string,
  kind: CategoryKind = 'expense',
) {
  return create(scope, { name, kind, color: '#3b82f6', icon: 'tag' })
}

function allCategories(scope: Scope) {
  return listCategories(scope, { includeArchived: true })
}

const idMutations = [
  {
    operation: 'update',
    run: (scope: Scope, id: string) =>
      updateCategory(scope, { id, name: 'Renamed' }, EDITED_AT),
  },
  {
    operation: 'archive',
    run: (scope: Scope, id: string) =>
      archiveCategory(scope, { id }, EDITED_AT),
  },
  {
    operation: 'unarchive',
    run: (scope: Scope, id: string) =>
      unarchiveCategory(scope, { id }, EDITED_AT),
  },
  {
    operation: 'delete',
    run: (scope: Scope, id: string) => deleteCategory(scope, { id }),
  },
]

/** Runs the promise and hands back the thrown AppError (must exist). */
async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  )
  expect(error, 'expected the service to throw').toBeInstanceOf(AppError)
  return error as AppError
}

let userA = ''
let userB = ''
let scopeA: Scope
let scopeB: Scope

beforeAll(async () => {
  await setupTestDb()
  // Tripwire (ADR-0013): everything this file queries must land in the test
  // database — through the substituted connection, not the dev pool.
  const result = await db.execute<{ db: string }>(
    sql`SELECT current_database() AS db`,
  )
  expect(result.rows[0]?.db).toBe('expense_tracker_test')
})

beforeEach(async () => {
  await truncateAll()
  userA = await insertUser('a@example.test', 'User A')
  userB = await insertUser('b@example.test', 'User B')
  scopeA = { userId: userA }
  scopeB = { userId: userB }
})

describe('seedUserDefaults (AC1.9, AC2.1, AC2.7)', () => {
  test('seeds exactly 18 rows: 13 expense in contract order, 5 income', async () => {
    await seedUserDefaults(userA)

    const rows = await listCategories(scopeA, { includeArchived: false })
    expect(rows).toHaveLength(18)

    const expense = rows.filter((row) => row.kind === 'expense')
    const income = rows.filter((row) => row.kind === 'income')
    expect(expense).toHaveLength(13)
    expect(income).toHaveLength(5)
    expect(expense.map((row) => row.name)).toEqual([...SEED_EXPENSE_NAMES])
    expect(income.map((row) => row.name)).toEqual([...SEED_INCOME_NAMES])
    expect(expense.map((row) => row.sortOrder)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ])
    expect(income.map((row) => row.sortOrder)).toEqual([1, 2, 3, 4, 5])
  })

  test('Rent, Utilities and Subscriptions are fixed; every seed is a visible seed row', async () => {
    await seedUserDefaults(userA)

    const rows = await listCategories(scopeA, { includeArchived: false })
    const fixed = rows.filter((row) => row.isFixed).map((row) => row.name)
    expect(fixed.sort()).toEqual(['Rent', 'Subscriptions', 'Utilities'])

    for (const row of rows) {
      expect(row.isSeed, row.name).toBe(true)
      expect(row.isArchived, row.name).toBe(false)
      expect(
        COLOR_HEX.test(row.color),
        `colour of ${row.name}: ${row.color}`,
      ).toBe(true)
    }
  })

  test('the 18 seeds carry distinct colours and distinct icons (AC2.1)', async () => {
    await seedUserDefaults(userA)

    const rows = await listCategories(scopeA, { includeArchived: false })
    const colors = new Set(rows.map((row) => row.color))
    const icons = new Set(rows.map((row) => row.icon))
    expect(colors.size).toBe(18)
    expect(icons.size).toBe(18)
    for (const icon of rows.map((row) => row.icon)) {
      expect(icon.length).toBeGreaterThanOrEqual(1)
    }
  })

  test('is idempotent: a retried seed hook never duplicates rows', async () => {
    await seedUserDefaults(userA)
    await seedUserDefaults(userA)

    const rows = await listCategories(scopeA, { includeArchived: true })
    expect(rows).toHaveLength(18)
  })

  test('seeding user B leaves user A untouched and gives B the same 18', async () => {
    await seedUserDefaults(userA)
    await seedUserDefaults(userB)

    expect(
      await listCategories(scopeA, { includeArchived: false }),
    ).toHaveLength(18)
    const forB = await listCategories(scopeB, { includeArchived: false })
    expect(forB).toHaveLength(18)
    // Same contract, independent rows (ids differ, names match).
    const forA = await listCategories(scopeA, { includeArchived: false })
    expect(forB.map((row) => row.id).sort()).not.toEqual(
      forA.map((row) => row.id).sort(),
    )
    expect(forB.map((row) => row.name)).toEqual(forA.map((row) => row.name))
  })
})

describe('createCategory (AC2.2)', () => {
  test('creates a row and returns the DTO with the injected now', async () => {
    const created = await create(scopeA, {
      name: '  Coffee Fund  ',
      kind: 'expense',
      icon: 'utensils',
      color: '#3B82F6',
      isFixed: true,
    })

    expect(created.id).toEqual(expect.any(String))
    expect(created.name).toBe('Coffee Fund')
    expect(created.kind).toBe('expense')
    expect(created.icon).toBe('utensils')
    expect(created.color).toBe('#3b82f6')
    expect(created.isFixed).toBe(true)
    expect(created.isSeed).toBe(false)
    expect(created.isArchived).toBe(false)
    expect(created.sortOrder).toBe(0) // exact integer
    expect(created.createdAt).toBe(NOW.toISOString())
    expect(created.updatedAt).toBe(NOW.toISOString())
  })

  test('defaults isFixed to false when omitted', async () => {
    const created = await create(scopeA, {
      name: 'Variable thing',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
    })
    expect(created.isFixed).toBe(false)
  })

  interface ValidationCase {
    label: string
    input: Record<string, unknown>
    /** The field the VALIDATION error must name; set for rejecting cases. */
    field?: string
    /** Set when the case is at a valid boundary and must create. */
    creates?: boolean
  }

  const cases: ValidationCase[] = [
    {
      label: 'name at the 40-char boundary creates',
      input: { name: 'x'.repeat(40) },
      creates: true,
    },
    {
      label: 'name one past the boundary is rejected',
      input: { name: 'x'.repeat(41) },
      field: 'name',
    },
    { label: 'empty name is rejected', input: { name: '' }, field: 'name' },
    {
      label: 'whitespace-only name is rejected',
      input: { name: '   ' },
      field: 'name',
    },
    {
      label: '5-digit colour is rejected',
      input: { color: '#12345' },
      field: 'color',
    },
    {
      label: 'named colour is rejected',
      input: { color: 'red' },
      field: 'color',
    },
    {
      label: 'colour with a non-hex digit is rejected',
      input: { color: '#12345g' },
      field: 'color',
    },
    {
      label: '7-digit colour is rejected',
      input: { color: '#1234567' },
      field: 'color',
    },
    {
      label: 'valid hex outside the palette is rejected',
      input: { color: '#112233' },
      field: 'color',
    },
    {
      label: 'unknown kind is rejected',
      input: { kind: 'other' },
      field: 'kind',
    },
    { label: 'empty icon is rejected', input: { icon: '' }, field: 'icon' },
    {
      label: 'unknown picker icon is rejected',
      input: { icon: 'coffee' },
      field: 'icon',
    },
    {
      label: 'oversized icon is rejected',
      input: { icon: 'x'.repeat(65) },
      field: 'icon',
    },
  ]

  test.each(cases)('$label', async (testCase) => {
    const base = {
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
      name: 'Boundary',
    }
    if (testCase.creates) {
      const created = await create(scopeA, { ...base, ...testCase.input })
      // The boundary value itself is the stored name (trimmed input wins).
      expect(created.name).toBe(
        typeof testCase.input.name === 'string'
          ? testCase.input.name
          : base.name,
      )
      return
    }
    const error = await appErrorOf(
      create(scopeA, { ...base, ...testCase.input }),
    )
    expect(error.code).toBe('VALIDATION')
    expect(error.status).toBe(400)
    expect(error.fieldErrors?.[testCase.field ?? '']).toEqual(
      expect.any(String),
    )
  })

  test('duplicate name in the same kind is case-insensitively a CONFLICT', async () => {
    await create(scopeA, {
      name: 'Coffee',
      kind: 'expense',
      icon: 'utensils',
      color: '#3b82f6',
    })

    const error = await appErrorOf(
      create(scopeA, {
        name: 'COFFEE',
        kind: 'expense',
        icon: 'utensils',
        color: '#3b82f6',
      }),
    )
    expect(error.code).toBe('CONFLICT')
    expect(error.status).toBe(409)
    // The message is user-readable and names the attempted name.
    expect(error.message).toContain('COFFEE')
  })

  test('a duplicate against an archived row is still a CONFLICT', async () => {
    const original = await create(scopeA, {
      name: 'Tea',
      kind: 'expense',
      icon: 'utensils',
      color: '#3b82f6',
    })
    await db
      .update(categories)
      .set({ isArchived: true })
      .where(eq(categories.id, original.id))

    const error = await appErrorOf(
      create(scopeA, {
        name: 'tea',
        kind: 'expense',
        icon: 'utensils',
        color: '#3b82f6',
      }),
    )
    expect(error.code).toBe('CONFLICT')
  })

  test('the same name under a different kind is allowed', async () => {
    const expense = await create(scopeA, {
      name: 'Coffee',
      kind: 'expense',
      icon: 'utensils',
      color: '#3b82f6',
    })
    const income = await create(scopeA, {
      name: 'Coffee',
      kind: 'income',
      icon: 'utensils',
      color: '#3b82f6',
    })
    expect(expense.id).not.toBe(income.id)

    const names = (await listCategories(scopeA, { includeArchived: false }))
      .filter((row) => row.name === 'Coffee')
      .map((row) => row.kind)
      .sort()
    expect(names).toEqual(['expense', 'income'])
  })

  test('the same name in the same kind is allowed for a different user', async () => {
    await create(scopeA, {
      name: 'Coffee',
      kind: 'expense',
      icon: 'utensils',
      color: '#3b82f6',
    })
    const forB = await create(scopeB, {
      name: 'Coffee',
      kind: 'expense',
      icon: 'utensils',
      color: '#3b82f6',
    })
    expect(forB.name).toBe('Coffee')
  })
})

describe('two-user isolation (AC1.10, ADR-0004)', () => {
  test("A's list never returns B's rows and vice versa", async () => {
    const markerA = await create(scopeA, {
      name: 'Marker A',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
    })
    const markerB = await create(scopeB, {
      name: 'Marker B',
      kind: 'expense',
      icon: 'tag',
      color: '#ef4444',
    })

    const forA = await listCategories(scopeA, { includeArchived: true })
    expect(forA.map((row) => row.id)).toContain(markerA.id)
    expect(forA.map((row) => row.id)).not.toContain(markerB.id)
    expect(forA.map((row) => row.name)).not.toContain('Marker B')

    const forB = await listCategories(scopeB, { includeArchived: true })
    expect(forB.map((row) => row.id)).toContain(markerB.id)
    expect(forB.map((row) => row.id)).not.toContain(markerA.id)
    expect(forB.map((row) => row.name)).not.toContain('Marker A')
  })

  test('reading the other user’s category id (or a guessed id) yields nothing, not a leak', async () => {
    const markerA = await create(scopeA, {
      name: 'Marker A',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
    })
    const markerB = await create(scopeB, {
      name: 'Marker B',
      kind: 'expense',
      icon: 'tag',
      color: '#ef4444',
    })

    const { findById } =
      await import('../../src/features/categories/server/repo')

    // B's real id read under A's scope: indistinguishable from missing
    // (the "guessed another user's id yields 404" contract at repo level —
    // the wire maps it to NOT_FOUND in Phase 2).
    expect(await findById(scopeA, markerB.id)).toBeUndefined()
    expect(await findById(scopeA, markerA.id)).toBeDefined()
    // A guessed (well-formed but nonexistent) id: same empty result.
    expect(await findById(scopeA, crypto.randomUUID())).toBeUndefined()
    // And B cannot read A's row either.
    expect(await findById(scopeB, markerA.id)).toBeUndefined()
  })

  test('creation takes ownership from the trusted scope, not the input', async () => {
    const own = await create(scopeA, {
      name: 'Marker A',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
      userId: scopeB.userId,
    })
    expect(await allCategories(scopeA)).toEqual([own])
    expect(await allCategories(scopeB)).toEqual([])
  })

  test.each(idMutations)(
    '$operation rejects foreign and missing IDs',
    async ({ operation, run }) => {
      const own = await addCategory(scopeA, 'Own')
      const foreign = await addCategory(scopeB, 'Foreign')
      const before =
        operation === 'unarchive'
          ? await archiveCategory(scopeB, { id: foreign.id }, NOW)
          : foreign

      const foreignError = await appErrorOf(run(scopeA, foreign.id))
      const missingError = await appErrorOf(run(scopeA, crypto.randomUUID()))
      expect(foreignError).toMatchObject({
        code: 'NOT_FOUND',
        status: 404,
        message: missingError.message,
      })
      expect(missingError).toMatchObject({ code: 'NOT_FOUND', status: 404 })
      expect(await allCategories(scopeA)).toEqual([own])
      expect(await allCategories(scopeB)).toEqual([before])
    },
  )

  test('reorder cannot replace an owned ID with a foreign or missing ID', async () => {
    const first = await addCategory(scopeA, 'First')
    const second = await addCategory(scopeA, 'Second')
    const foreign = await addCategory(scopeB, 'Foreign')

    for (const id of [foreign.id, crypto.randomUUID()]) {
      const error = await appErrorOf(
        reorderCategories(
          scopeA,
          {
            kind: 'expense',
            expectedIds: [first.id, second.id],
            ids: [second.id, id],
          },
          EDITED_AT,
        ),
      )
      expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404 })
      expect(await allCategories(scopeA)).toEqual([first, second])
      expect(await allCategories(scopeB)).toEqual([foreign])
    }
  })

  test('deleting a user cascades their categories away (schema ownership)', async () => {
    const markerA = await create(scopeA, {
      name: 'Marker A',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
    })
    await db.delete(users).where(eq(users.id, userA))

    const left = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, markerA.id))
    expect(left).toEqual([])
  })
})

describe('updateCategory (AC2.3, AC2.6, AC2.7)', () => {
  test('updates a seeded category in place and immediately exposes it in the active list', async () => {
    await seedUserDefaults(userA)
    const activeExpenses = () => listCategories(scopeA, { kind: 'expense' })
    const before = await activeExpenses()
    const seed = before.find((row) => row.name === 'Food & Dining')
    if (!seed) throw new Error('missing Food & Dining seed')

    const updated = await updateCategory(
      scopeA,
      {
        id: seed.id,
        name: '  Eating out  ',
        color: '#3B82F6',
        icon: 'heart',
        isFixed: true,
      },
      EDITED_AT,
    )
    expect(updated).toEqual({
      ...seed,
      name: 'Eating out',
      color: '#3b82f6',
      icon: 'heart',
      isFixed: true,
      updatedAt: EDITED_AT.toISOString(),
    })
    expect(await activeExpenses()).toEqual(
      before.map((row) => (row.id === seed.id ? updated : row)),
    )
  })

  test('a partial edit may change only casing and may use names from another kind or user', async () => {
    const original = await addCategory(scopeA, 'Coffee')
    const income = await addCategory(scopeA, 'Budget', 'income')
    const foreign = await addCategory(scopeB, 'Budget')
    const recased = await updateCategory(
      scopeA,
      { id: original.id, name: 'COFFEE' },
      EDITED_AT,
    )
    expect(recased).toEqual({
      ...original,
      name: 'COFFEE',
      updatedAt: EDITED_AT.toISOString(),
    })

    const renamed = await updateCategory(
      scopeA,
      { id: original.id, name: 'budget' },
      RESTORED_AT,
    )
    expect(renamed).toEqual({
      ...original,
      name: 'budget',
      updatedAt: RESTORED_AT.toISOString(),
    })
    expect(await allCategories(scopeA)).toEqual([renamed, income])
    expect(await allCategories(scopeB)).toEqual([foreign])
  })

  test('unrelated edits preserve readable off-picker legacy colors and icons', async () => {
    const { id } = await addCategory(scopeA, 'Legacy')
    const appearance = { color: '#AABBCC', icon: 'coffee' }
    await db.update(categories).set(appearance).where(eq(categories.id, id))
    const [before] = await allCategories(scopeA)
    expect(before).toMatchObject(appearance)

    await expect(
      updateCategory(scopeA, { id, name: 'Renamed legacy' }, EDITED_AT),
    ).resolves.toEqual({
      ...before,
      name: 'Renamed legacy',
      updatedAt: EDITED_AT.toISOString(),
    })
    expect(await allCategories(scopeA)).toEqual([
      expect.objectContaining({ ...appearance, name: 'Renamed legacy' }),
    ])
  })

  test('concurrent partial edits to disjoint fields both survive', async () => {
    const { id } = await addCategory(scopeA, 'Original')
    await Promise.all([
      updateCategory(scopeA, { id, name: 'Renamed' }, EDITED_AT),
      updateCategory(scopeA, { id, color: '#EF4444' }, EDITED_AT),
    ])
    expect(await allCategories(scopeA)).toEqual([
      expect.objectContaining({
        id,
        name: 'Renamed',
        color: '#ef4444',
        icon: 'tag',
      }),
    ])
  })

  test.each([false, true])(
    'rejects a duplicate rename atomically (target archived: %s)',
    async (archived) => {
      const first = await addCategory(scopeA, 'Coffee')
      const second = await addCategory(scopeA, 'Tea')
      if (archived) await archiveCategory(scopeA, { id: first.id }, NOW)
      const before = await allCategories(scopeA)

      const error = await appErrorOf(
        updateCategory(
          scopeA,
          { id: second.id, name: 'COFFEE', icon: 'heart' },
          EDITED_AT,
        ),
      )
      expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
      expect(error.fieldErrors?.name).toContain('COFFEE')
      expect(await allCategories(scopeA)).toEqual(before)
    },
  )

  test('accepts a 40-character name and a standalone false fixed flag', async () => {
    const original = await create(scopeA, {
      name: 'Fixed cost',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
      isFixed: true,
    })
    const name = 'x'.repeat(40)
    const renamed = await updateCategory(
      scopeA,
      { id: original.id, name },
      EDITED_AT,
    )
    const variable = await updateCategory(
      scopeA,
      { id: original.id, isFixed: false },
      RESTORED_AT,
    )
    expect(renamed.name).toBe(name)
    expect(variable).toEqual({
      ...renamed,
      isFixed: false,
      updatedAt: RESTORED_AT.toISOString(),
    })
    expect(await allCategories(scopeA)).toEqual([variable])
  })

  test.each([
    { label: 'empty patch', patch: {}, message: /at least one/ },
    { label: 'blank name', patch: { name: '   ' }, field: 'name' },
    {
      label: '41-character name',
      patch: { name: 'x'.repeat(41) },
      field: 'name',
    },
    { label: 'invalid colour', patch: { color: '#12345g' }, field: 'color' },
    {
      label: 'off-palette colour',
      patch: { color: '#112233' },
      field: 'color',
    },
    { label: 'blank icon', patch: { icon: '' }, field: 'icon' },
    { label: 'unknown picker icon', patch: { icon: 'coffee' }, field: 'icon' },
    {
      label: 'non-boolean fixed flag',
      patch: { isFixed: 'false' },
      field: 'isFixed',
    },
    {
      label: 'immutable kind',
      patch: { name: 'Valid', kind: 'income' },
      message: /kind/,
    },
    {
      label: 'archive state cannot be patched',
      patch: { name: 'Valid', isArchived: true },
      message: /isArchived/,
    },
    {
      label: 'client-provided ownership',
      patch: { name: 'Valid', userId: 'someone-else' },
      message: /userId/,
    },
  ])(
    'rejects $label without changing the row',
    async ({ patch, field, message }) => {
      const own = await addCategory(scopeA, 'Original')
      const error = await appErrorOf(
        updateCategory(scopeA, { id: own.id, ...patch }, EDITED_AT),
      )
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
      if (field) expect(error.fieldErrors?.[field]).toEqual(expect.any(String))
      if (message) expect(error.message).toMatch(message)
      expect(await allCategories(scopeA)).toEqual([own])
    },
  )

  test('concurrent renames to the same case-insensitive name leave exactly one winner', async () => {
    const first = await addCategory(scopeA, 'First')
    const second = await addCategory(scopeA, 'Second')
    const attempts = [
      { original: first, name: 'Shared' },
      { original: second, name: 'SHARED' },
    ]
    const results = await Promise.allSettled(
      attempts.map(({ original, name }) =>
        updateCategory(scopeA, { id: original.id, name }, EDITED_AT),
      ),
    )
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    const stored = await allCategories(scopeA)
    expect(stored).toHaveLength(2)
    for (const [index, { original, name }] of attempts.entries()) {
      const result = results[index]
      const row = stored.find((entry) => entry.id === original.id)
      if (result?.status === 'fulfilled') {
        expect(row).toEqual({
          ...original,
          name,
          updatedAt: EDITED_AT.toISOString(),
        })
        expect(result.value).toEqual(row)
      } else {
        expect(result?.reason).toMatchObject({ code: 'CONFLICT', status: 409 })
        expect(row).toEqual(original)
      }
    }
  })
})

describe('listCategories: filters and stable ordering', () => {
  test('archived rows are hidden by default and restored with includeArchived', async () => {
    await seedUserDefaults(userA)
    const alpha = await create(scopeA, {
      name: 'Alpha',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
    })
    await db
      .update(categories)
      .set({ isArchived: true })
      .where(eq(categories.id, alpha.id))

    const visible = await listCategories(scopeA, { includeArchived: false })
    expect(visible.map((row) => row.id)).not.toContain(alpha.id)
    expect(visible).toHaveLength(18) // only the seeds remain visible

    const including = await listCategories(scopeA, { includeArchived: true })
    expect(including.map((row) => row.id)).toContain(alpha.id)
    expect(including).toHaveLength(19)
  })

  test('the kind filter returns only that kind', async () => {
    await seedUserDefaults(userA)
    await create(scopeA, {
      name: 'Zulu',
      kind: 'income',
      icon: 'tag',
      color: '#3b82f6',
    })

    const income = await listCategories(scopeA, {
      kind: 'income',
      includeArchived: false,
    })
    expect(income).toHaveLength(6) // 5 seeds + Zulu
    for (const row of income) expect(row.kind).toBe('income')

    const expense = await listCategories(scopeA, {
      kind: 'expense',
      includeArchived: false,
    })
    expect(expense).toHaveLength(13)
    for (const row of expense) expect(row.kind).toBe('expense')
  })

  test('ordering is kind, then sortOrder, then name — always', async () => {
    await seedUserDefaults(userA)
    await create(scopeA, {
      name: 'Alpha',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
    })
    await create(scopeA, {
      name: 'Beta',
      kind: 'expense',
      icon: 'tag',
      color: '#3b82f6',
    })
    await create(scopeA, {
      name: 'Zulu',
      kind: 'income',
      icon: 'tag',
      color: '#3b82f6',
    })

    const rows = await listCategories(scopeA, { includeArchived: true })

    // Created rows carry sortOrder 0, so they precede the seeds of their kind;
    // the two expense rows with equal sortOrder fall back to name order.
    const expected: Array<[string, number, string]> = [
      ['expense', 0, 'Alpha'],
      ['expense', 0, 'Beta'],
      ...SEED_EXPENSE_NAMES.map(
        (name, index) =>
          ['expense', index + 1, name] as [string, number, string],
      ),
      ['income', 0, 'Zulu'],
      ...SEED_INCOME_NAMES.map(
        (name, index) =>
          ['income', index + 1, name] as [string, number, string],
      ),
    ]
    expect(
      rows.map(
        (row) =>
          [row.kind, row.sortOrder, row.name] as [string, number, string],
      ),
    ).toEqual(expected)
  })
})

describe('archive, unarchive and delete', () => {
  test('archive hides the same row from the default list; unarchive restores it', async () => {
    const travel = await addCategory(scopeA, 'Travel')
    const active = () => listCategories(scopeA, { kind: 'expense' })
    expect(await active()).toEqual([travel])

    const target = { id: travel.id }
    const archived = await archiveCategory(scopeA, target, EDITED_AT)
    expect(archived).toEqual({
      ...travel,
      isArchived: true,
      updatedAt: EDITED_AT.toISOString(),
    })
    expect(await active()).toEqual([])
    expect(await allCategories(scopeA)).toEqual([archived])
    expect(await archiveCategory(scopeA, target, RESTORED_AT)).toEqual(archived)

    const restored = await unarchiveCategory(scopeA, target, RESTORED_AT)
    expect(restored).toEqual({
      ...travel,
      updatedAt: RESTORED_AT.toISOString(),
    })
    expect(await active()).toEqual([restored])
    const retriedAt = new Date('2026-06-18T10:30:00.000Z')
    expect(await unarchiveCategory(scopeA, target, retriedAt)).toEqual(restored)
  })

  test.each(idMutations)(
    '$operation validates an empty ID',
    async ({ run }) => {
      const own = await addCategory(scopeA, 'Original')
      const error = await appErrorOf(run(scopeA, ''))
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
      expect(error.fieldErrors?.id).toEqual(expect.any(String))
      expect(await allCategories(scopeA)).toEqual([own])
    },
  )

  test.each([false, true])(
    'permanently deletes an unreferenced row (archived: %s)',
    async (archived) => {
      const own = await addCategory(scopeA, 'Removable')
      const neighbor = await addCategory(scopeA, 'Keep')
      if (archived) await archiveCategory(scopeA, { id: own.id }, EDITED_AT)

      expect(await deleteCategory(scopeA, { id: own.id })).toEqual({
        id: own.id,
      })
      expect(await categoryRepo.findById(scopeA, own.id)).toBeUndefined()
      expect(await allCategories(scopeA)).toEqual([neighbor])
      const error = await appErrorOf(deleteCategory(scopeA, { id: own.id }))
      expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404 })
    },
  )

  // The budgets counts are REAL since Phase 6 (task 6.1) — the end-to-end
  // AC2.4/AC2.5 budget guard lives in the 'AC2.4 budget guard' describe
  // below, which drives the guard through actual budgets. The spy table
  // here pins the delete-message formatting for the transactions branch.
  const zeroCounts = {
    transactions: 0,
    budgets: 0,
    activeBudgets: 0,
  }

  test.each([
    {
      label: 'transactions (including trash)',
      counts: { transactions: 3 },
      message: '3 transaction(s) (including trash)',
    },
  ])(
    'delete is blocked by $label without removing the row',
    async ({ counts, message }) => {
      const own = await addCategory(scopeA, 'Referenced')
      const spy = vi
        .spyOn(categoryRepo, 'countReferences')
        .mockResolvedValueOnce({
          ...zeroCounts,
          ...counts,
        })
      try {
        const error = await appErrorOf(deleteCategory(scopeA, { id: own.id }))
        expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
        expect(error.message).toContain(message)
        expect(await allCategories(scopeA)).toEqual([own])
      } finally {
        spy.mockRestore()
      }
    },
  )
})

describe('AC2.4 budget guard (Phase 6, tasks 6.1 + 6.5)', () => {
  /** A real monthly budget on `categoryId` via the budgets service. */
  function setBudgetOn(
    scope: Scope,
    categoryId: string,
    input: Record<string, unknown> = {},
  ) {
    return setBudget(scope, { categoryId, amount: '5000', ...input }, NOW)
  }

  test('delete of a budgeted category is refused with the budget count', async () => {
    const own = await addCategory(scopeA, 'Budgeted')
    await setBudgetOn(scopeA, own.id)
    const error = await appErrorOf(deleteCategory(scopeA, { id: own.id }))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(error.message).toContain('1 budget(s)')
    // The row survives (delete only works for unreferenced rows, AC2.5).
    expect(await allCategories(scopeA)).toEqual([own])
  })

  test('archive of a category with an active budget is refused (AC2.4)', async () => {
    const own = await addCategory(scopeA, 'Budgeted')
    await setBudgetOn(scopeA, own.id)
    const error = await appErrorOf(archiveCategory(scopeA, { id: own.id }, EDITED_AT))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(error.message).toContain('1 active budget(s)')
    expect(await allCategories(scopeA)).toEqual([own])
  })

  test('a future-month budget also blocks archiving (planning ahead)', async () => {
    const own = await addCategory(scopeA, 'Planned')
    await setBudgetOn(scopeA, own.id, { month: '2026-07' })
    const error = await appErrorOf(archiveCategory(scopeA, { id: own.id }, EDITED_AT))
    expect(error.message).toContain('1 active budget(s)')
  })

  test('a REMOVED budget no longer blocks archive but still blocks delete', async () => {
    const own = await addCategory(scopeA, 'Removed budget')
    await setBudgetOn(scopeA, own.id)
    await removeBudget(scopeA, { categoryId: own.id }, NOW)
    // AC2.4: archiving proceeds — the budget no longer applies.
    const archived = await archiveCategory(scopeA, { id: own.id }, EDITED_AT)
    expect(archived.isArchived).toBe(true)
    // AC2.5: the soft-removed budget ROW still references the category, so
    // the delete guard reports it exactly like the FK would.
    const error = await appErrorOf(deleteCategory(scopeA, { id: own.id }))
    expect(error.message).toContain('1 budget(s)')
  })

  test('historical transactions and a removed budget do not block archive', async () => {
    const own = await addCategory(scopeA, 'Historical')
    await createTransaction(
      scopeA,
      { kind: 'expense', amount: '100', date: '2026-06-02', categoryId: own.id },
      NOW,
    )
    await setBudgetOn(scopeA, own.id)
    await removeBudget(scopeA, { categoryId: own.id }, NOW)
    const archived = await archiveCategory(scopeA, { id: own.id }, EDITED_AT)
    expect(archived.isArchived).toBe(true)
    expect(await listCategories(scopeA, {})).toEqual([])
    expect(await allCategories(scopeA)).toEqual([archived])
  })

  test('another user’s budget does not count against this category', async () => {
    const own = await addCategory(scopeA, 'Only mine')
    // User B budgets THEIR OWN category — none of it may count for A's
    // delete guard (counts are scoped by ownedFilter like everything else).
    const theirs = await addCategory(scopeB, 'Theirs')
    await setBudgetOn(scopeB, theirs.id)
    // A's category has no budgets of its own → the delete succeeds.
    expect(await deleteCategory(scopeA, { id: own.id })).toEqual({ id: own.id })
  })

  test('a budgeted category of another user is NOT_FOUND for delete (no leak)', async () => {
    const own = await addCategory(scopeA, 'Mine')
    await setBudgetOn(scopeA, own.id)
    const error = await appErrorOf(deleteCategory(scopeB, { id: own.id }))
    expect(error.code).toBe('NOT_FOUND')
  })
})

describe('AC2.4 recurring rule guard (Phase 4, task 4.4)', () => {
  /** An active expense rule anchored in the past against `categoryId`. */
  async function addRule(scope: Scope, categoryId: string): Promise<string> {
    return (
      await createRule(
        scope,
        {
          kind: 'expense',
          title: 'Rent',
          amountMinor: 2_400_000,
          categoryId,
          frequency: 'monthly',
          startDate: '2026-05-01',
        },
        NOW,
      )
    ).id
  }

  test('archive is refused while an ACTIVE rule uses the category, with the count', async () => {
    const own = await addCategory(scopeA, 'Guarded')
    await addRule(scopeA, own.id)
    const error = await appErrorOf(
      archiveCategory(scopeA, { id: own.id }, EDITED_AT),
    )
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(error.message).toContain('1 active recurring rule(s)')
    expect(await allCategories(scopeA)).toEqual([own])
  })

  test('delete is refused while any rule uses the category, with the count', async () => {
    const own = await addCategory(scopeA, 'Guarded')
    await addRule(scopeA, own.id)
    const error = await appErrorOf(deleteCategory(scopeA, { id: own.id }))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(error.message).toContain('1 recurring rule(s)')
    expect(await categoryRepo.findById(scopeA, own.id)).toBeDefined()
  })

  test('archive is allowed after the rule is CANCELLED (AC2.4: active only)', async () => {
    const own = await addCategory(scopeA, 'Guarded')
    const ruleId = await addRule(scopeA, own.id)
    await cancelRule(scopeA, { id: ruleId }, EDITED_AT)
    const archived = await archiveCategory(scopeA, { id: own.id }, EDITED_AT)
    expect(archived.isArchived).toBe(true)
  })

  test('delete stays refused after cancellation (the rule row still references it)', async () => {
    const own = await addCategory(scopeA, 'Guarded')
    const ruleId = await addRule(scopeA, own.id)
    await cancelRule(scopeA, { id: ruleId }, EDITED_AT)
    const error = await appErrorOf(deleteCategory(scopeA, { id: own.id }))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
    expect(error.message).toContain('1 recurring rule(s)')
  })

  test('archive ignores a TRASHED rule (not active), delete still refused', async () => {
    const own = await addCategory(scopeA, 'Guarded')
    const ruleId = await addRule(scopeA, own.id)
    await db
      .update(recurringRules)
      .set({ deletedAt: EDITED_AT })
      .where(eq(recurringRules.id, ruleId))
    const archived = await archiveCategory(scopeA, { id: own.id }, EDITED_AT)
    expect(archived.isArchived).toBe(true)
    const error = await appErrorOf(deleteCategory(scopeA, { id: own.id }))
    expect(error).toMatchObject({ code: 'CONFLICT', status: 409 })
  })

  test('another user’s rule does not block (counts are scoped)', async () => {
    const own = await addCategory(scopeA, 'Guarded')
    const foreign = await addCategory(scopeB, 'Guarded')
    await addRule(scopeB, foreign.id)
    expect(await deleteCategory(scopeA, { id: own.id })).toEqual({ id: own.id })
  })
})

describe('reorderCategories', () => {
  test('persists one complete order including archived rows, isolated by kind and owner', async () => {
    const first = await addCategory(scopeA, 'First')
    const second = await addCategory(scopeA, 'Second')
    const archived = await archiveCategory(scopeA, { id: second.id }, NOW)
    const third = await addCategory(scopeA, 'Third')
    const income = await addCategory(scopeA, 'Salary', 'income')
    const foreign = await addCategory(scopeB, 'Foreign')

    const desired = [third, archived, first]
    const reordered = await reorderCategories(
      scopeA,
      {
        kind: 'expense',
        expectedIds: [first.id, archived.id, third.id],
        ids: desired.map((row) => row.id),
      },
      EDITED_AT,
    )
    const expected = desired.map((row, index) => ({
      ...row,
      sortOrder: index + 1,
      updatedAt: EDITED_AT.toISOString(),
    }))
    expect(reordered).toEqual(expected)
    expect(await allCategories(scopeA)).toEqual([...expected, income])
    expect(await listCategories(scopeA, { kind: 'expense' })).toEqual(
      expected.filter((row) => !row.isArchived),
    )
    expect(await allCategories(scopeB)).toEqual([foreign])
  })

  test('accepts an empty complete order for a kind with no rows', async () => {
    const income = await addCategory(scopeA, 'Salary', 'income')
    expect(
      await reorderCategories(
        scopeA,
        { kind: 'expense', expectedIds: [], ids: [] },
        EDITED_AT,
      ),
    ).toEqual([])
    expect(await allCategories(scopeA)).toEqual([income])
  })

  test.each([
    { ids: [] },
    { expectedIds: ['duplicate', 'duplicate'], ids: [] },
  ])(
    'requires a complete snapshot without duplicates ($expectedIds)',
    async (input) => {
      const error = await appErrorOf(
        reorderCategories(scopeA, { kind: 'expense', ...input }, EDITED_AT),
      )
      expect(error).toMatchObject({
        code: 'VALIDATION',
        status: 400,
        fieldErrors: { expectedIds: expect.any(String) },
      })
    },
  )

  test.each([
    {
      label: 'duplicate ID',
      ids: ['second', 'second'],
      code: 'VALIDATION',
      status: 400,
    },
    {
      label: 'invalid ID',
      ids: ['second', 'empty'],
      code: 'VALIDATION',
      status: 400,
    },
    {
      label: 'wrong kind ID',
      ids: ['second', 'income'],
      code: 'NOT_FOUND',
      status: 404,
    },
    {
      label: 'omitted archived ID',
      ids: ['second'],
      code: 'CONFLICT',
      status: 409,
    },
    {
      label: 'empty list for a nonempty kind',
      ids: [],
      code: 'CONFLICT',
      status: 409,
    },
  ] as const)(
    'rejects $label without persisting a partial reorder',
    async ({ ids, code, status }) => {
      const first = await addCategory(scopeA, 'First')
      const second = await addCategory(scopeA, 'Second')
      const income = await addCategory(scopeA, 'Salary', 'income')
      const archived = await archiveCategory(scopeA, { id: first.id }, NOW)
      const byLabel = { second: second.id, income: income.id, empty: '' }

      const error = await appErrorOf(
        reorderCategories(
          scopeA,
          {
            kind: 'expense',
            expectedIds: [first.id, second.id],
            ids: ids.map((label) => byLabel[label]),
          },
          EDITED_AT,
        ),
      )
      expect(error).toMatchObject({ code, status })
      if (code === 'VALIDATION') {
        expect(error.fieldErrors?.ids).toEqual(expect.any(String))
      }
      expect(await allCategories(scopeA)).toEqual([archived, second, income])
    },
  )

  test('a reorder racing creation either commits in full first or rejects a stale list', async () => {
    const first = await addCategory(scopeA, 'First')
    const second = await addCategory(scopeA, 'Second')
    const [reorder, creation] = await Promise.allSettled([
      reorderCategories(
        scopeA,
        {
          kind: 'expense',
          expectedIds: [first.id, second.id],
          ids: [second.id, first.id],
        },
        EDITED_AT,
      ),
      addCategory(scopeA, 'Third'),
    ])
    if (creation.status === 'rejected') throw creation.reason

    const stored = await allCategories(scopeA)
    if (reorder.status === 'fulfilled') {
      const ordered = [second, first].map((row, index) => ({
        ...row,
        sortOrder: index + 1,
        updatedAt: EDITED_AT.toISOString(),
      }))
      expect(reorder.value).toEqual(ordered)
      expect(stored).toEqual([creation.value, ...ordered])
    } else {
      expect(reorder.reason).toMatchObject({ code: 'CONFLICT', status: 409 })
      expect(stored).toEqual([first, second, creation.value])
    }
  })

  test('only one of two concurrent reorders against the same original order commits', async () => {
    const first = await addCategory(scopeA, 'First')
    const second = await addCategory(scopeA, 'Second')
    const third = await addCategory(scopeA, 'Third')
    const expectedIds = [first.id, second.id, third.id]
    const orders = [
      [second.id, first.id, third.id],
      [third.id, second.id, first.id],
    ]
    const results = await Promise.allSettled(
      orders.map((ids) =>
        reorderCategories(
          scopeA,
          { kind: 'expense', expectedIds, ids },
          EDITED_AT,
        ),
      ),
    )
    const winner = results.findIndex((result) => result.status === 'fulfilled')
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1)
    expect(
      results.find((result) => result.status === 'rejected'),
    ).toMatchObject({
      reason: { code: 'CONFLICT', status: 409 },
    })
    expect((await allCategories(scopeA)).map((row) => row.id)).toEqual(
      orders[winner],
    )
  })
})
