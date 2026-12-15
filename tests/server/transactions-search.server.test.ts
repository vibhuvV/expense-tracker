/**
 * Phase 8 full search and filter (task 8.1, AC12.2/AC12.3): the extended
 * transactions list filters against a real PostgreSQL — inclusive from/to
 * calendar-day ranges (mutually exclusive with month), raw-string amount
 * bounds parsed once into paise, multi-category IN-lists with the singular
 * deep-link alias folded in, the widened `q` scope (notes OR tag names OR
 * category name, wildcards as literal text), combined filters, keyset
 * pagination under a new filter, and two-user isolation for every new
 * filter (ADR-0004).
 *
 * Connection-substitution seam (ADR-0013 amendment): the hoisted vi.mock
 * must stay the FIRST statement so the repositories bind to this process's
 * schema.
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
import {
  recurringRules,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import { createCategory } from '../../src/features/categories/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import {
  createTransaction,
  listTransactions,
  softDeleteTransaction,
} from '../../src/features/transactions/server/service'
import { AppError } from '../../src/lib/errors'
import { setupTestDb, truncateAll } from '../helpers/db'

const NOW = new Date('2026-06-15T10:30:00.000Z')
const TRASHED_AT = new Date('2026-06-16T10:30:00.000Z')

/** Runs the promise and hands back the thrown AppError (must exist). */
async function appErrorOf(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  )
  expect(error, 'expected the service to throw').toBeInstanceOf(AppError)
  return error as AppError
}

let scopeA: Scope
let scopeB: Scope
let foodA = ''
let swiggyA = ''
let foodB = ''
let swiggyB = ''

interface FixtureIds {
  tagTx: string
  noteTx: string
  catTx: string
  beforeTx: string
  afterTx: string
  rupeeTx: string
  decTx: string
  janTx: string
  pctTx: string
  slashTx: string
}

let idsA: FixtureIds
let idsB: FixtureIds

/**
 * One mirrored fixture per user: identical shapes and search text
 * ('swiggy', 'Groceries', 'Swiggy Orders') so the isolation tests can prove
 * no cross-user leak even when every filter value collides.
 */
async function seedUser(
  scope: Scope,
  foodId: string,
  swiggyId: string,
): Promise<FixtureIds> {
  const create = (overrides: Record<string, unknown>, categoryId: string) =>
    createTransaction(
      scope,
      {
        kind: 'expense',
        amount: '100',
        date: '2026-06-10',
        categoryId,
        ...overrides,
      },
      NOW,
    )
  return {
    tagTx: (await create({ tags: ['Swiggy'] }, foodId)).id,
    noteTx: (
      await create(
        { date: '2026-06-11', amount: '200', notes: 'swiggy order #42' },
        foodId,
      )
    ).id,
    catTx: (
      await create(
        { date: '2026-06-12', amount: '300', notes: 'dinner' },
        swiggyId,
      )
    ).id,
    beforeTx: (await create({ date: '2026-06-09', amount: '400' }, foodId)).id,
    afterTx: (await create({ date: '2026-06-13', amount: '500' }, foodId)).id,
    rupeeTx: (
      await create(
        { date: '2026-06-14', amount: '1,000.50', notes: 'weekly big shop' },
        foodId,
      )
    ).id,
    decTx: (await create({ date: '2025-12-31', amount: '10' }, foodId)).id,
    janTx: (await create({ date: '2026-01-01', amount: '11' }, foodId)).id,
    pctTx: (
      await create(
        { date: '2026-06-08', amount: '60', tags: ['50% off_a'] },
        foodId,
      )
    ).id,
    slashTx: (
      await create({ date: '2026-06-07', amount: '61', tags: ['a\\b'] }, foodId)
    ).id,
  }
}

beforeAll(async () => {
  await setupTestDb()
})

beforeEach(async () => {
  await truncateAll()
  const [a] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      name: 'User A',
      email: 'search-a@example.test',
      emailVerified: true,
    })
    .returning({ id: users.id })
  const [b] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      name: 'User B',
      email: 'search-b@example.test',
      emailVerified: true,
    })
    .returning({ id: users.id })
  if (!a || !b) throw new Error('user fixtures missing')
  scopeA = { userId: a.id }
  scopeB = { userId: b.id }
  const category = async (scope: Scope, name: string) =>
    (
      await createCategory(
        scope,
        { name, kind: 'expense', color: '#3b82f6', icon: 'tag' },
        NOW,
      )
    ).id
  foodA = await category(scopeA, 'Groceries')
  swiggyA = await category(scopeA, 'Swiggy Orders')
  foodB = await category(scopeB, 'Groceries')
  swiggyB = await category(scopeB, 'Swiggy Orders')
  idsA = await seedUser(scopeA, foodA, swiggyA)
  idsB = await seedUser(scopeB, foodB, swiggyB)
})

/** Set comparison helper (list order is date DESC; set membership is the point). */
function sorted(values: string[]): string[] {
  return [...values].sort()
}

describe('from/to date range (inclusive, AC12.2)', () => {
  test('both bounds are inclusive; rows just outside are excluded', async () => {
    const page = await listTransactions(scopeA, {
      from: '2026-06-10',
      to: '2026-06-12',
    })
    expect(sorted(page.items.map((row) => row.id))).toEqual(
      sorted([idsA.tagTx, idsA.noteTx, idsA.catTx]),
    )
  })

  test('a same-day range matches exactly that day', async () => {
    const page = await listTransactions(scopeA, {
      from: '2026-06-11',
      to: '2026-06-11',
    })
    expect(page.items.map((row) => row.id)).toEqual([idsA.noteTx])
  })

  test('the range crosses year ends as plain calendar days', async () => {
    const page = await listTransactions(scopeA, {
      from: '2025-12-31',
      to: '2026-01-01',
    })
    expect(sorted(page.items.map((row) => row.id))).toEqual(
      sorted([idsA.decTx, idsA.janTx]),
    )
  })

  test('a single endpoint is a one-sided range', async () => {
    const onwards = await listTransactions(scopeA, { from: '2026-06-13' })
    expect(sorted(onwards.items.map((row) => row.id))).toEqual(
      sorted([idsA.afterTx, idsA.rupeeTx]),
    )
    const until = await listTransactions(scopeA, { to: '2026-06-09' })
    expect(sorted(until.items.map((row) => row.id))).toEqual(
      sorted([idsA.beforeTx, idsA.pctTx, idsA.slashTx, idsA.decTx, idsA.janTx]),
    )
  })

  test('from > to is a VALIDATION error on `to`', async () => {
    const error = await appErrorOf(
      listTransactions(scopeA, { from: '2026-06-12', to: '2026-06-10' }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.to).toEqual(expect.any(String))
  })

  test('an impossible calendar day is a VALIDATION error on its own field', async () => {
    const badFrom = await appErrorOf(
      listTransactions(scopeA, { from: '2026-02-30' }),
    )
    expect(badFrom).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(badFrom.fieldErrors?.from).toEqual(expect.any(String))

    const badTo = await appErrorOf(
      listTransactions(scopeA, { to: '2026-13-01' }),
    )
    expect(badTo).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(badTo.fieldErrors?.to).toEqual(expect.any(String))
  })

  test('month together with from (or with to alone) is a VALIDATION error', async () => {
    for (const extra of [{ from: '2026-06-01' }, { to: '2026-06-30' }]) {
      const error = await appErrorOf(
        listTransactions(scopeA, { month: '2026-06', ...extra }),
      )
      expect(error, JSON.stringify(extra)).toMatchObject({
        code: 'VALIDATION',
        status: 400,
      })
      expect(error.fieldErrors?.month).toEqual(expect.any(String))
    }
  })

  test('a soft-deleted row leaves the range view (trash excluded)', async () => {
    await softDeleteTransaction(scopeA, { id: idsA.noteTx }, TRASHED_AT)
    const page = await listTransactions(scopeA, {
      from: '2026-06-10',
      to: '2026-06-12',
    })
    expect(sorted(page.items.map((row) => row.id))).toEqual(
      sorted([idsA.tagTx, idsA.catTx]),
    )
  })
})

describe('amount range (raw strings parsed once, inclusive)', () => {
  test('boundary equality matches: amount == min and amount == max both hit', async () => {
    const atBounds = await listTransactions(scopeA, {
      amountMin: '200',
      amountMax: '200',
    })
    expect(atBounds.items.map((row) => row.id)).toEqual([idsA.noteTx])

    const aboveMin = await listTransactions(scopeA, { amountMin: '200.01' })
    expect(aboveMin.items.map((row) => row.id)).not.toContain(idsA.noteTx)
    const belowMax = await listTransactions(scopeA, { amountMax: '199.99' })
    expect(belowMax.items.map((row) => row.id)).not.toContain(idsA.noteTx)
  })

  test('an inclusive window filters by paise, and comma-grouped input parses', async () => {
    const window = await listTransactions(scopeA, {
      amountMin: '150',
      amountMax: '1,000.50',
    })
    // 200, 300, 400, 500 and the ₹1,000.50 row sit inside; 100 does not…
    expect(sorted(window.items.map((row) => row.id))).toEqual(
      sorted([
        idsA.noteTx,
        idsA.catTx,
        idsA.beforeTx,
        idsA.afterTx,
        idsA.rupeeTx,
      ]),
    )
    // …and the raw '1,000.50' parsed identically to '1000.5'.
    const plain = await listTransactions(scopeA, { amountMin: '1000.5' })
    expect(plain.items.map((row) => row.id)).toContain(idsA.rupeeTx)
  })

  test('min > max is a VALIDATION error on `amountMax`', async () => {
    const error = await appErrorOf(
      listTransactions(scopeA, { amountMin: '500', amountMax: '100' }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.amountMax).toEqual(expect.any(String))
  })

  test.each([
    { label: 'not a number', value: 'swiggy', text: 'like 1,250.50' },
    { label: 'negative', value: '-5', text: 'positive' },
    { label: 'three decimals', value: '12.345', text: '2 decimals' },
    { label: 'zero', value: '0', text: 'greater than zero' },
    { label: 'empty', value: '  ', text: 'enter an amount' },
  ])(
    'a $label amountMin surfaces the parse reason as a field error',
    async ({ value, text }) => {
      const error = await appErrorOf(
        listTransactions(scopeA, { amountMin: value }),
      )
      expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
      expect(error.fieldErrors?.amountMin).toEqual(expect.any(String))
      expect(error.fieldErrors?.amountMin?.toLowerCase()).toContain(text)
    },
  )

  test('the same parse guard guards amountMax', async () => {
    const error = await appErrorOf(
      listTransactions(scopeA, { amountMax: 'lots' }),
    )
    expect(error).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(error.fieldErrors?.amountMax).toEqual(expect.any(String))
  })
})

describe('multi-category filter and the singular alias', () => {
  test('categoryIds [one] selects exactly that category, same as the alias', async () => {
    const viaArray = await listTransactions(scopeA, { categoryIds: [foodA] })
    const viaAlias = await listTransactions(scopeA, { categoryId: foodA })
    expect(viaArray.items.map((row) => row.id)).toEqual(
      viaAlias.items.map((row) => row.id),
    )
    expect(viaArray.items.every((row) => row.categoryId === foodA)).toBe(true)
  })

  test('categoryIds [two] unions both; duplicates fold; both params merge', async () => {
    const both = await listTransactions(scopeA, {
      categoryIds: [foodA, swiggyA],
    })
    expect(sorted(both.items.map((row) => row.id))).toEqual(
      sorted(Object.values(idsA)),
    )

    const duplicated = await listTransactions(scopeA, {
      categoryIds: [foodA, foodA],
    })
    const single = await listTransactions(scopeA, { categoryIds: [foodA] })
    expect(duplicated.items.map((row) => row.id)).toEqual(
      single.items.map((row) => row.id),
    )

    const merged = await listTransactions(scopeA, {
      categoryId: swiggyA,
      categoryIds: [foodA],
    })
    expect(sorted(merged.items.map((row) => row.id))).toEqual(
      sorted(both.items.map((row) => row.id)),
    )
  })

  test('more than 10 categories or a non-uuid entry is VALIDATION', async () => {
    const eleven = Array.from({ length: 11 }, () => crypto.randomUUID())
    const tooMany = await appErrorOf(
      listTransactions(scopeA, { categoryIds: eleven }),
    )
    expect(tooMany).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(tooMany.fieldErrors?.categoryIds).toEqual(expect.any(String))

    const malformed = await appErrorOf(
      listTransactions(scopeA, { categoryIds: ['not-a-uuid'] }),
    )
    expect(malformed).toMatchObject({ code: 'VALIDATION', status: 400 })
    expect(malformed.fieldErrors?.categoryIds).toEqual(expect.any(String))
  })
})

describe('q scope: notes OR tag names OR category name (AC12.3)', () => {
  test('one search term finds all three scopes, case-insensitively', async () => {
    const page = await listTransactions(scopeA, { q: 'SWIGGY' })
    expect(sorted(page.items.map((row) => row.id))).toEqual(
      sorted([idsA.tagTx, idsA.noteTx, idsA.catTx]),
    )
  })

  test('% and _ are literal text inside tag names too', async () => {
    const percent = await listTransactions(scopeA, { q: '50%' })
    expect(percent.items.map((row) => row.id)).toEqual([idsA.pctTx])

    const underscore = await listTransactions(scopeA, { q: 'off_a' })
    expect(underscore.items.map((row) => row.id)).toEqual([idsA.pctTx])

    // The literal 'off_a' pattern must NOT match 'offxa'…
    expect((await listTransactions(scopeA, { q: 'OFFXA' })).items).toEqual([])
    // …and '50X OFF' does not contain the literal '50%'.
    expect((await listTransactions(scopeA, { q: '50X OFF' })).items).toEqual([])
  })

  test('a literal backslash in a tag name matches only itself', async () => {
    const slash = await listTransactions(scopeA, { q: '\\' })
    expect(slash.items.map((row) => row.id)).toEqual([idsA.slashTx])
    const whole = await listTransactions(scopeA, { q: 'a\\b' })
    expect(whole.items.map((row) => row.id)).toEqual([idsA.slashTx])
  })

  test('an unmatched q returns nothing; q + tags + range combine with AND', async () => {
    expect((await listTransactions(scopeA, { q: 'zomato' })).items).toEqual([])

    const combined = await listTransactions(scopeA, {
      q: 'swiggy',
      tags: ['swiggy'],
      from: '2026-06-10',
      to: '2026-06-10',
    })
    expect(combined.items.map((row) => row.id)).toEqual([idsA.tagTx])
  })
})

describe('recurring-only combined with a range (AC12.2)', () => {
  test('recurring:true/false split inside the same date window', async () => {
    // A monthly rule whose first occurrence (2026-06-10) is past due — the
    // materialiser generates the row the manual fixture shares a date with.
    const ruleId = (
      await db
        .insert(recurringRules)
        .values({
          id: crypto.randomUUID(),
          userId: scopeA.userId,
          kind: 'expense',
          title: 'Rent',
          amountMinor: 2_400_000,
          currency: 'INR',
          categoryId: foodA,
          frequency: 'monthly',
          startDate: '2026-06-10',
          generateFromDate: '2026-06-10',
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        })
        .returning({ id: recurringRules.id })
    )[0]?.id
    if (!ruleId) throw new Error('rule insert returned no row')
    const materialised = await materializeForUser(scopeA, NOW)
    expect(materialised.transactionsCreated).toBe(1)
    const [generated] = await db
      .select({ id: transactionsTable.id })
      .from(transactionsTable)
      .where(eq(transactionsTable.recurringRuleId, ruleId))
    if (!generated) throw new Error('materialiser created no transaction')

    const window = { from: '2026-06-10', to: '2026-06-10' }
    const generatedOnly = await listTransactions(scopeA, {
      ...window,
      recurring: true,
    })
    expect(generatedOnly.items.map((row) => row.id)).toEqual([generated.id])
    expect(generatedOnly.items[0]?.isRecurring).toBe(true)

    const manualOnly = await listTransactions(scopeA, {
      ...window,
      recurring: false,
    })
    expect(manualOnly.items.map((row) => row.id)).toEqual([idsA.tagTx])
    expect(manualOnly.items[0]?.isRecurring).toBe(false)
  })
})

describe('pagination stays keyset-stable under a new filter', () => {
  test('walking amountMin pages collects every match once, in date order', async () => {
    const created: string[] = []
    for (let index = 1; index <= 7; index++) {
      created.push(
        (
          await createTransaction(
            scopeA,
            {
              kind: 'expense',
              amount: `${index * 1000}`,
              date: `2026-05-${String(index).padStart(2, '0')}`,
              categoryId: foodA,
            },
            NOW,
          )
        ).id,
      )
    }
    // ₹3,000–₹7,000 match amountMin '2,500': five rows, newest date first.
    // (Every seeded fixture is below ₹1,100, so it cannot pollute the walk.)
    const expected = created.slice(2).reverse()

    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await listTransactions(scopeA, {
        amountMin: '2500',
        pageSize: 2,
        cursor,
      })
      seen.push(...page.items.map((row) => row.id))
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(seen).toEqual(expected)
    expect(new Set(seen).size).toBe(seen.length)
  })

  test('a row inserted mid-scroll under a range filter never shifts pages', async () => {
    const older = (
      await createTransaction(
        scopeA,
        {
          kind: 'expense',
          amount: '100',
          date: '2026-04-01',
          categoryId: foodA,
        },
        NOW,
      )
    ).id
    const boundary = (
      await createTransaction(
        scopeA,
        {
          kind: 'expense',
          amount: '100',
          date: '2026-04-02',
          categoryId: foodA,
        },
        NOW,
      )
    ).id

    const page1 = await listTransactions(scopeA, {
      from: '2026-04-01',
      to: '2026-04-30',
      pageSize: 1,
    })
    expect(page1.items.map((row) => row.id)).toEqual([boundary])

    // A NEWER in-range row arrives before page 2 is read: the keyset must
    // not re-serve or shift the original tail.
    await createTransaction(
      scopeA,
      { kind: 'expense', amount: '100', date: '2026-04-05', categoryId: foodA },
      NOW,
    )
    const page2 = await listTransactions(scopeA, {
      from: '2026-04-01',
      to: '2026-04-30',
      pageSize: 10,
      cursor: page1.nextCursor ?? '',
    })
    expect(page2.items.map((row) => row.id)).toEqual([older])
    expect(page2.nextCursor).toBeNull()
  })
})

describe('two-user isolation for every new filter (ADR-0004)', () => {
  test('mirrored data under identical filters never crosses users', async () => {
    const ofA = Object.values(idsA)

    const range = await listTransactions(scopeB, {
      from: '2026-06-10',
      to: '2026-06-12',
    })
    expect(range.items.some((row) => ofA.includes(row.id))).toBe(false)
    expect(sorted(range.items.map((row) => row.id))).toEqual(
      sorted([idsB.tagTx, idsB.noteTx, idsB.catTx]),
    )

    const amounts = await listTransactions(scopeB, {
      amountMin: '150',
      amountMax: '1000',
    })
    expect(amounts.items.some((row) => ofA.includes(row.id))).toBe(false)
    expect(sorted(amounts.items.map((row) => row.id))).toEqual(
      sorted([idsB.noteTx, idsB.catTx, idsB.beforeTx, idsB.afterTx]),
    )

    // A's category ids are invisible to B: the IN-list simply matches none
    // of B's rows — never an error, never a leak.
    const foreignCategories = await listTransactions(scopeB, {
      categoryIds: [foodA, swiggyA],
    })
    expect(foreignCategories.items).toEqual([])

    const search = await listTransactions(scopeB, { q: 'swiggy' })
    expect(search.items.some((row) => ofA.includes(row.id))).toBe(false)
    // B's own tag, note and category hits — same term, own rows only.
    expect(sorted(search.items.map((row) => row.id))).toEqual(
      sorted([idsB.tagTx, idsB.noteTx, idsB.catTx]),
    )
  })
})

describe('q edge cases: pure wildcards and blank input', () => {
  test('a q of ONLY wildcard characters matches nothing (never everything)', async () => {
    // '%%' as a LIKE would match every row — the escaped literal must
    // match only text containing a literal '%%', which no fixture has.
    expect((await listTransactions(scopeA, { q: '%%' })).items).toEqual([])
    expect((await listTransactions(scopeA, { q: '__' })).items).toEqual([])
    expect((await listTransactions(scopeA, { q: '%_%' })).items).toEqual([])
    // A backslash-percent sequence is also literal text, not an escape.
    expect((await listTransactions(scopeA, { q: '\\%' })).items).toEqual([])
  })

  test('a whitespace-only q is the absent filter (trim → no constraint)', async () => {
    // The contract trims q; the service maps '' to "no filter", so a blank
    // search box lists everything — pinned so it can never silently become
    // a wildcard search instead.
    const blank = await listTransactions(scopeA, { q: '   ' })
    const absent = await listTransactions(scopeA, {})
    expect(blank.items.map((row) => row.id)).toEqual(
      absent.items.map((row) => row.id),
    )
    expect(blank.items).toHaveLength(10)
  })
})

describe('keyset pagination across a year boundary inside one range', () => {
  test('walking 2025-12-28…2026-01-03 page by page keeps exact date order', async () => {
    // Seven rows spanning New Year — five new plus the seeded decTx
    // (2025-12-31) and janTx (2026-01-01). Dates stay unique so the walk is
    // deterministic: the year boundary falls between page 2 and page 3, so
    // the (date, id) keyset tuple must compare correctly across 2026→2025
    // (ISO days sort lexicographically).
    const byDate = new Map<string, string>()
    for (const date of [
      '2025-12-28',
      '2025-12-29',
      '2025-12-30',
      '2026-01-02',
      '2026-01-03',
    ]) {
      const created = await createTransaction(
        scopeA,
        {
          kind: 'expense',
          amount: '100',
          date,
          categoryId: foodA,
        },
        NOW,
      )
      byDate.set(date, created.id)
    }
    // Newest first: January 2026 rows before December 2025 rows, every
    // date unique.
    const expected = [
      byDate.get('2026-01-03'),
      byDate.get('2026-01-02'),
      idsA.janTx, // 2026-01-01 — the seeded New Year row
      idsA.decTx, // 2025-12-31 — the seeded year-end row
      byDate.get('2025-12-30'),
      byDate.get('2025-12-29'),
      byDate.get('2025-12-28'),
    ]
    if (expected.some((id) => id === undefined)) {
      throw new Error('fixture ids missing')
    }

    const range = { from: '2025-12-28', to: '2026-01-03' }
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await listTransactions(scopeA, {
        ...range,
        pageSize: 2,
        cursor,
      })
      seen.push(...page.items.map((row) => row.id))
      cursor = page.nextCursor ?? undefined
      pages += 1
    } while (cursor)
    expect(pages).toBe(4) // 2 + 2 + 2 + 1 — page 3 starts fresh-year rows
    expect(seen).toEqual(expected)
    expect(new Set(seen).size).toBe(seen.length)
  })
})
