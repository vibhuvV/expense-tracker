/**
 * Task 5.5, second half: run the insights read models against a fixture of
 * meaningful size and record EXPLAIN (ANALYZE, BUFFERS) for the aggregate
 * statements of src/features/insights/server/queries.ts (five since Phase 5;
 * Phase 6's AC8.4 wiring adds the budgets feature's per-category spend
 * aggregate to monthInsights and card reporting adds cash flow — seven in total, per `FROM "transactions"`).
 *
 * The fixture: 10 users × 24 months × (8 expense categories × 3 rows + 1
 * income row) ≈ 6,300 transactions, formulaic paise amounts, ~8 % of them
 * soft-deleted, user A also holding a few USD rows (ADR-0005). Expected
 * aggregates are computed in this file from the same seeded rows — the JS
 * reference the SQL must reproduce exactly (integer paise, per currency).
 *
 * Statement capture: a scoped patch of pg.Client.prototype.query records
 * every statement containing `FROM "transactions"` while one dashboardMonth
 * and one monthInsights call run; the patched prototype is restored in
 * afterAll. Each captured statement is EXPLAINed with its parameters
 * inlined — these are the REAL statements Drizzle sends, not a paraphrase.
 * The backend expects `transactions_user_date_idx` to serve the (user_id,
 * date) predicates (Architecture §8); a full-seq-scan plan here would be a
 * phase-9 performance finding.
 *
 * Isolation: schema-per-process harness (ADR-0013); the patch never leaks
 * (single fork, afterAll restore). No writes happen after seeding, so the
 * correctness check and the plans see one stable fixture.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import pg from 'pg'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import type { Scope } from '../../src/db/owned'
import { db, pool } from '../../src/db/client'
import {
  categories as categoriesTable,
  transactions as transactionsTable,
  users,
} from '../../src/db/schema'
import {
  dashboardMonth,
  monthInsights,
} from '../../src/features/insights/server/queries'
import { setupTestDb } from '../helpers/db'

const NOW = new Date('2026-07-15T10:30:00.000Z')
const TODAY = '2026-07-15'
const MONTH = '2026-07'

const EXPENSE_CATEGORIES = 8
const ROWS_PER_CATEGORY = 3
const OTHER_USERS = 9
/** 24 months of history per user, so the 12-month window of `2026-07`
 *  filters HALF of each user's rows — enough selectivity for the planner to
 *  weigh the (user_id, date) index against the bare user_id prefixes. */
const SEED_MONTH_COUNT = 24

/** The last SEED_MONTH_COUNT months ending at 2026-07. */
const SEED_MONTHS: string[] = []
{
  let year = 2026
  let month = 8 // one past July; the loop steps back first
  while (SEED_MONTHS.length < SEED_MONTH_COUNT) {
    month -= 1
    if (month === 0) {
      month = 12
      year -= 1
    }
    SEED_MONTHS.unshift(`${year}-${String(month).padStart(2, '0')}`)
  }
}

interface SeededRow {
  userIdx: number
  monthIdx: number
  catIdx: number
  kind: 'expense' | 'income'
  currency: string
  amountMinor: number
  deleted: boolean
}
const seededRows: SeededRow[] = []

/** Deterministic paise amount: 10,000 … 49,999 (₹100 … ₹499.99). */
function expenseAmount(
  userIdx: number,
  catIdx: number,
  rowIdx: number,
  monthIdx: number,
): number {
  return (
    10_000 +
    ((catIdx * 7 + rowIdx * 13 + monthIdx * 17 + userIdx * 29) % 40_000)
  )
}

/** The reference aggregate the SQL must reproduce, per (kind, currency). */
function referenceTotal(
  month: string,
  kind: 'expense' | 'income',
  currency: string,
): number {
  const monthIdx = SEED_MONTHS.indexOf(month)
  return seededRows
    .filter(
      (row) =>
        row.userIdx === 0 &&
        !row.deleted &&
        row.monthIdx === monthIdx &&
        row.kind === kind &&
        row.currency === currency,
    )
    .reduce((sum, row) => sum + row.amountMinor, 0)
}

let dashboardView: Awaited<ReturnType<typeof dashboardMonth>>
let dashboardMs = 0
let cardsJsonFirst = ''
let cardsJsonSecond = ''

interface CapturedStatement {
  text: string
  values: unknown[]
}
let captured: CapturedStatement[] = []
const originalClientQuery = pg.Client.prototype.query

beforeAll(async () => {
  await setupTestDb()
  await db.execute(sql`select current_database() as db`) // ADR-0013 tripwire

  // --- seed: 10 users, each with 9 categories and their own transactions
  const rows: Array<typeof transactionsTable.$inferInsert> = []
  let userAId = ''
  for (let userIdx = 0; userIdx < 1 + OTHER_USERS; userIdx++) {
    const userId = crypto.randomUUID()
    if (userIdx === 0) userAId = userId
    await db.insert(users).values({
      id: userId,
      name: `Bulk ${userIdx}`,
      email: `bulk-${userIdx}@example.test`,
      emailVerified: true,
    })
    const ids: string[] = []
    for (let c = 0; c < EXPENSE_CATEGORIES; c++) {
      const id = crypto.randomUUID()
      ids.push(id)
      await db.insert(categoriesTable).values({
        id,
        userId,
        name: `Bulk Cat ${userIdx}-${c}`,
        kind: 'expense',
        icon: 'tag',
        color: '#3b82f6',
        isFixed: c === 0,
      })
    }
    const salaryId = crypto.randomUUID()
    ids.push(salaryId)
    await db.insert(categoriesTable).values({
      id: salaryId,
      userId,
      name: `Bulk Salary ${userIdx}`,
      kind: 'income',
      icon: 'wallet',
      color: '#22c55e',
    })

    for (const [monthIdx, month] of SEED_MONTHS.entries()) {
      for (let c = 0; c < EXPENSE_CATEGORIES; c++) {
        const categoryId = ids[c]
        if (!categoryId) throw new Error(`missing expense category ${c}`)
        for (let r = 0; r < ROWS_PER_CATEGORY; r++) {
          const deleted = r === 0 && c % 4 === 0 // ~8 % soft-deleted
          const amountMinor = expenseAmount(userIdx, c, r, monthIdx)
          rows.push({
            id: crypto.randomUUID(),
            userId,
            kind: 'expense',
            amountMinor,
            currency: 'INR',
            date: `${month}-${String(2 + r * 10).padStart(2, '0')}`,
            categoryId,
            deletedAt: deleted ? NOW : null,
          })
          seededRows.push({
            userIdx,
            monthIdx,
            catIdx: c,
            kind: 'expense',
            currency: 'INR',
            amountMinor,
            deleted,
          })
        }
      }
      const incomeMinor = 500_000 + userIdx * 1_000
      rows.push({
        id: crypto.randomUUID(),
        userId,
        kind: 'income',
        amountMinor: incomeMinor,
        currency: 'INR',
        date: `${month}-05`,
        categoryId: salaryId,
        deletedAt: null,
      })
      seededRows.push({
        userIdx,
        monthIdx,
        catIdx: EXPENSE_CATEGORIES,
        kind: 'income',
        currency: 'INR',
        amountMinor: incomeMinor,
        deleted: false,
      })
    }

    // User A also holds USD rows — per-currency discipline at scale.
    if (userIdx === 0) {
      const usdCategoryId = ids[0]
      if (!usdCategoryId) throw new Error('missing USD expense category')
      for (const [r, amountMinor] of [5_000, 7_000, 9_000].entries()) {
        rows.push({
          id: crypto.randomUUID(),
          userId,
          kind: 'expense',
          amountMinor,
          currency: 'USD',
          date: `${MONTH}-${String(3 + r).padStart(2, '0')}`,
          categoryId: usdCategoryId,
          deletedAt: null,
        })
        seededRows.push({
          userIdx: 0,
          monthIdx: SEED_MONTHS.length - 1,
          catIdx: 0,
          kind: 'expense',
          currency: 'USD',
          amountMinor,
          deleted: false,
        })
      }
      rows.push({
        id: crypto.randomUUID(),
        userId,
        kind: 'income',
        amountMinor: 20_000,
        currency: 'USD',
        date: `${MONTH}-06`,
        categoryId: salaryId,
        deletedAt: null,
      })
      seededRows.push({
        userIdx: 0,
        monthIdx: SEED_MONTHS.length - 1,
        catIdx: EXPENSE_CATEGORIES,
        kind: 'income',
        currency: 'USD',
        amountMinor: 20_000,
        deleted: false,
      })
    }
  }
  for (let start = 0; start < rows.length; start += 500) {
    await db.insert(transactionsTable).values(rows.slice(start, start + 500))
  }
  await pool.query('ANALYZE transactions')
  await pool.query('ANALYZE categories')

  // --- capture the real statements and time the read models --------
  captured = []
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    const config = args[0] as { text?: string; values?: unknown[] } | string
    if (
      typeof config === 'object' &&
      typeof config.text === 'string' &&
      /from\s+"transactions"/i.test(config.text)
    ) {
      // Drizzle's node-postgres session passes values as the SECOND argument.
      const values = Array.isArray(config.values)
        ? config.values
        : Array.isArray(args[1])
          ? (args[1] as unknown[])
          : []
      captured.push({ text: config.text, values })
    }
    return (originalClientQuery as (...a: unknown[]) => unknown).apply(
      this,
      args,
    ) as never
  }

  const scopeA: Scope = { userId: userAId }
  const input = { month: MONTH, today: TODAY }
  const started = performance.now()
  dashboardView = await dashboardMonth(scopeA, input)
  dashboardMs = performance.now() - started
  const insightsFirst = await monthInsights(scopeA, input)
  cardsJsonFirst = JSON.stringify(insightsFirst.cards)
  const insightsSecond = await monthInsights(scopeA, input)
  cardsJsonSecond = JSON.stringify(insightsSecond.cards)
})

afterAll(() => {
  pg.Client.prototype.query = originalClientQuery
})

/** Inlines $n parameters so the statement can be EXPLAINed verbatim. */
function inlineParams(text: string, values: unknown[]): string {
  return text.replace(/\$(\d+)/g, (match, index: string) => {
    const value = values[Number(index) - 1]
    if (value === undefined) return match
    if (typeof value === 'number') return String(value)
    if (value === null) return 'NULL'
    return `'${String(value).replace(/'/g, "''")}'`
  })
}

describe('insights read models at scale (≈6,300 transactions)', () => {
  test('the SQL aggregates equal the JS reference, per currency, exactly', () => {
    expect(dashboardView.month).toBe(MONTH)
    const inrExpenses = referenceTotal(MONTH, 'expense', 'INR')
    const usdExpenses = referenceTotal(MONTH, 'expense', 'USD')
    const inrIncome = referenceTotal(MONTH, 'income', 'INR')
    expect(inrExpenses).toBeGreaterThan(0)
    expect(dashboardView.kpis.expenses).toEqual([
      { currency: 'INR', amountMinor: inrExpenses },
      { currency: 'USD', amountMinor: usdExpenses },
    ])
    expect(dashboardView.kpis.income).toEqual([
      { currency: 'INR', amountMinor: inrIncome },
      { currency: 'USD', amountMinor: 20_000 },
    ])
    expect(dashboardView.kpis.savings).toEqual([
      { currency: 'INR', amountMinor: inrIncome - inrExpenses },
      { currency: 'USD', amountMinor: -1_000 }, // $200 income − $210 expenses
    ])

    // A mid-window series bucket matches too.
    const march = '2026-03'
    expect(dashboardView.series.months[7]).toEqual({
      month: march,
      income: [
        {
          currency: 'INR',
          amountMinor: referenceTotal(march, 'income', 'INR'),
        },
      ],
      expenses: [
        {
          currency: 'INR',
          amountMinor: referenceTotal(march, 'expense', 'INR'),
        },
      ],
    })

    // 8 INR categories + 1 USD category, all within the top 8 per currency.
    expect(dashboardView.categories.slices).toHaveLength(9)
    expect(dashboardView.categories.other).toEqual([])
    const sliceSum = dashboardView.categories.slices.reduce(
      (sum, slice) => sum + slice.amountMinor,
      0,
    )
    expect(sliceSum).toBe(inrExpenses + usdExpenses)
  })

  test('insight cards are deterministic across repeated runs', () => {
    expect(cardsJsonFirst).toBe(cardsJsonSecond)
    expect(JSON.parse(cardsJsonFirst) as unknown).toBeInstanceOf(Array)
  })

  test('dashboardMonth wall-clock is recorded (budget asserted per-statement below)', () => {
    // A wall-clock ceiling over a cold end-to-end service call is a flake on
    // a loaded CI runner — the per-statement EXPLAIN assertions below own
    // the 500 ms budget, so here we only record the number.
    console.info(`dashboardMonth wall clock: ${dashboardMs.toFixed(1)} ms`)
    expect(dashboardMs).toBeGreaterThan(0)
  })
})

describe('EXPLAIN of the seven read-model statements', () => {
  test('each statement is served by transactions_user_date_idx in < 500 ms', async () => {
    // dashboardMonth and monthInsights run the SAME five aggregate
    // statements; Phase 6 (AC8.4) adds the budgets feature's per-category
    // spend aggregate for the month (its budget-row query reads FROM
    // "budgets" and is not captured here). Dedupe by SQL text → seven.
    const distinct = [...new Map(captured.map((s) => [s.text, s])).values()]
    expect(distinct).toHaveLength(7)

    const summaries: string[] = []
    for (const [i, statement] of distinct.entries()) {
      const plan = await pool.query(
        `EXPLAIN (ANALYZE, BUFFERS) ${inlineParams(statement.text, statement.values)}`,
      )
      const text = plan.rows
        .map((row) => String((row as { 'QUERY PLAN': string })['QUERY PLAN']))
        .join('\n')
      const execution = /Execution Time: ([\d.]+) ms/.exec(text)
      // NaN fails the < 500 assertion below, so a missing line never hides.
      const ms = execution ? Number(execution[1]) : Number.NaN
      expect(execution, `plan ${i} lacks an Execution Time`).not.toBeNull()
      summaries.push(
        `#${i + 1}: ${ms.toFixed(3)} ms — ${text
          .split('\n')
          .filter((line) =>
            /Index Scan|Bitmap|Seq Scan|Sort|HashAggregate|rows=/i.test(line),
          )
          .slice(0, 4)
          .map((line) => line.trim())
          .join(' | ')}`,
      )
      console.log(
        `\n===== EXPLAIN statement ${i + 1} (exec ${ms} ms) =====\n${text}\n`,
      )
      // The backend's claim under test: the (user_id, date) index serves
      // every per-user, per-month aggregate.
      expect(text).toContain('transactions_user_date_idx')
      expect(ms).toBeLessThan(500)
    }
    console.log(`PLAN SUMMARIES\n${summaries.join('\n')}`)
  })
})
