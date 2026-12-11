/**
 * Categories service against a real PostgreSQL (task 1.7, plan 1.4):
 * the 18-seed contract (AC1.9, AC2.1, AC2.7), add-category validation and
 * uniqueness (AC2.2), and the two-user isolation block (AC1.10, ADR-0004).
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
import { categories, users } from '../../src/db/schema'
import { AppError } from '../../src/lib/errors'
import {
  createCategory,
  listCategories,
  seedUserDefaults,
} from '../../src/features/categories/server/service'
import { setupTestDb, truncateAll } from '../helpers/db'

/**
 * Fixed instant for every `now` the service takes (never the wall clock).
 * Timestamps must come back as exactly this ISO string.
 */
const NOW = new Date('2026-06-15T10:30:00.000Z')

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
      icon: 'coffee',
      color: '#AABBCC',
      isFixed: true,
    })

    expect(created.id).toEqual(expect.any(String))
    expect(created.name).toBe('Coffee Fund')
    expect(created.kind).toBe('expense')
    expect(created.icon).toBe('coffee')
    expect(created.color).toBe('#aabbcc')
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
      color: '#112233',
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
      label: 'unknown kind is rejected',
      input: { kind: 'other' },
      field: 'kind',
    },
    { label: 'empty icon is rejected', input: { icon: '' }, field: 'icon' },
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
      color: '#112233',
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
      icon: 'coffee',
      color: '#101010',
    })

    const error = await appErrorOf(
      create(scopeA, {
        name: 'COFFEE',
        kind: 'expense',
        icon: 'coffee',
        color: '#101010',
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
      icon: 'coffee',
      color: '#101010',
    })
    await db
      .update(categories)
      .set({ isArchived: true })
      .where(eq(categories.id, original.id))

    const error = await appErrorOf(
      create(scopeA, {
        name: 'tea',
        kind: 'expense',
        icon: 'coffee',
        color: '#101010',
      }),
    )
    expect(error.code).toBe('CONFLICT')
  })

  test('the same name under a different kind is allowed', async () => {
    const expense = await create(scopeA, {
      name: 'Coffee',
      kind: 'expense',
      icon: 'coffee',
      color: '#101010',
    })
    const income = await create(scopeA, {
      name: 'Coffee',
      kind: 'income',
      icon: 'coffee',
      color: '#101010',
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
      icon: 'coffee',
      color: '#101010',
    })
    const forB = await create(scopeB, {
      name: 'Coffee',
      kind: 'expense',
      icon: 'coffee',
      color: '#101010',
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
      color: '#111111',
    })
    const markerB = await create(scopeB, {
      name: 'Marker B',
      kind: 'expense',
      icon: 'tag',
      color: '#222222',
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
      color: '#111111',
    })
    const markerB = await create(scopeB, {
      name: 'Marker B',
      kind: 'expense',
      icon: 'tag',
      color: '#222222',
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

  test('deleting a user cascades their categories away (schema ownership)', async () => {
    const markerA = await create(scopeA, {
      name: 'Marker A',
      kind: 'expense',
      icon: 'tag',
      color: '#111111',
    })
    await db.delete(users).where(eq(users.id, userA))

    const left = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, markerA.id))
    expect(left).toEqual([])
  })
})

describe('listCategories: filters and stable ordering', () => {
  test('archived rows are hidden by default and restored with includeArchived', async () => {
    await seedUserDefaults(userA)
    const alpha = await create(scopeA, {
      name: 'Alpha',
      kind: 'expense',
      icon: 'tag',
      color: '#111111',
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
      color: '#111111',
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
      color: '#111111',
    })
    await create(scopeA, {
      name: 'Beta',
      kind: 'expense',
      icon: 'tag',
      color: '#111111',
    })
    await create(scopeA, {
      name: 'Zulu',
      kind: 'income',
      icon: 'tag',
      color: '#111111',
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
