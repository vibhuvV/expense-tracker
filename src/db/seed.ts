/**
 * Demo-data seeder (task 3.4) — a DEV-ONLY tool, run as `pnpm db:seed`.
 *
 * Generates ~400 convincing transactions (six calendar months ending with
 * the current month) plus tags, monthly budgets and savings goals for ONE
 * existing dev user, identified by `--email=<address>`. The user must
 * already exist — sign up once through the app first: the seed never INSERTs
 * into `users`, so Better Auth's adapter stays the only writer of auth rows
 * and a hand-made row cannot bypass it. The user's default categories (18
 * seeds from sign-up) are reused; missing ones abort the run with a clear
 * message.
 *
 * Money (ADR-0005): the generator produces integer paise directly (integer
 * arithmetic only, no floats, no JS bigint); summaries format through
 * formatMoney(). Dates (ADR-0006): ISO strings only, built with the dates
 * lib; "today" comes from todayIn('Asia/Kolkata'); weekday/lookups use
 * Temporal on those strings — never JS Date. The current month is capped at
 * today so no demo row is future-dated.
 *
 * Writes go through the transactions REPOSITORY inside ONE transaction per
 * month (the brief's batching escape hatch): 400 separate service calls
 * would mean 400 transactions + advisory locks + per-row reloads, and a
 * failure would leave half a month behind. Ownership scoping (ownedFilter /
 * ownedValues), tag find-or-create and the revision-log mechanics stay in
 * the repo; the create-revision diff replicates the service's snapshot
 * shape (AC3.5 / ADR-0015) so history reads uniformly.
 *
 * Budgets and goals (Phase 6, task 6.5 demo data) go through the SERVICES
 * instead — setBudget/createGoal/addGoalEntry/achieveGoal — so
 * effective_from, revision rows, entry signing and the terminal achieved
 * state behave exactly as production. Budget amounts derive from the
 * seeded CURRENT month-to-date spend by integer math, so the Over / At
 * limit / Warning / OK states are deterministic, not random: the biggest
 * category is Over (its limit is 80 % of the spend, so 125 % used), the
 * runner-up sits at exactly 100 % (At limit — paid to the limit, not an
 * overrun), the third at ≥ 80 % (Warning; exactly 80 % when the spend
 * divides by 4), the fourth at 50 % (OK). Goals: one
 * steadily funded with a far-out target (plus one withdrawal to demo
 * signed entries), one visibly behind with a meaningful required monthly
 * saving, one fully funded and ACHIEVED (terminal).
 *
 * Guards: refuses under NODE_ENV=production; refuses to overwrite a user
 * with >20 transactions unless --force is passed. --force deletes ONLY
 * this user's transaction, transaction_tag, budget, goal and goal-entry
 * rows (ownership-scoped); tags, categories and the append-only revision
 * history are kept.
 *
 * Deterministic: a fixed PRNG seed means re-running a month window produces
 * the same data, so --force re-seeds are comparable.
 *
 * Usage: pnpm db:seed --email=dev@example.com [--force]
 */
import { count, eq } from 'drizzle-orm'

import { listCategories } from '../features/categories/server/service.ts'
import { setBudget } from '../features/budgets/server/service.ts'
import { budgetStatus } from '../features/budgets/status.ts'
import type { BudgetStatus } from '../features/budgets/schema.ts'
import {
  achieveGoal,
  addGoalEntry,
  createGoal,
  withdrawGoalEntry,
} from '../features/goals/server/service.ts'
import { TRANSACTION_ENTITY } from '../features/transactions/server/service.ts'
import * as txnRepo from '../features/transactions/server/repo.ts'
import type {
  NewTransaction,
  TagRow,
} from '../features/transactions/server/repo.ts'
import type { TransactionKind } from '../features/transactions/schema.ts'
import { AppError } from '../lib/errors.ts'
import {
  addDays,
  addMonths,
  isIsoDate,
  monthRange,
  todayIn,
} from '../lib/dates.ts'
import { MAX_AMOUNT_MINOR, formatMoney, sumMinor } from '../lib/money.ts'
import { db, pool } from './client.ts'
import { ownedFilter, type Scope } from './owned.ts'
import {
  budgets,
  goalEntries,
  savingsGoals,
  tags,
  transactionTags,
  transactions,
  users,
} from './schema/index.ts'

/** Iteration 1 is single-currency (INR) — same default as the service. */
const DEFAULT_CURRENCY = 'INR'

/** The seed's calendar zone; matches the users.time_zone default. */
const SEED_TIME_ZONE = 'Asia/Kolkata'

/** Fixed PRNG seed: --force re-seeds stay comparable run to run. */
const PRNG_SEED = 0x5eed_2026

/** Guard threshold from the task brief: >20 rows requires --force. */
const OVERWRITE_THRESHOLD = 20

interface Draft {
  kind: TransactionKind
  date: string
  categoryName: string
  amountMinor: number
  tags: string[]
  notes: string | null
}

interface MonthStats {
  month: string
  rows: number
}

interface Totals {
  expenseRows: number
  expenseMinor: number
  incomeRows: number
  incomeMinor: number
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage(): never {
  console.error(
    'Usage: pnpm db:seed --email=<address> [--force]\n' +
      '  --email   dev account to seed (must exist — sign up via the app first)\n' +
      "  --force   replace this user's existing transactions, budgets and goals " +
      '(only if >20 transaction rows)',
  )
  process.exit(1)
}

function parseArgs(): { email: string; force: boolean } {
  if (process.env.NODE_ENV === 'production') {
    console.error(
      'db:seed is a dev tool — refusing to run with NODE_ENV=production.',
    )
    process.exit(1)
  }
  let email: string | undefined
  let force = false
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--email=')) {
      email = arg.slice('--email='.length).trim()
    } else if (arg === '--force') {
      force = true
    } else {
      console.error(`Unknown argument: ${arg}`)
      usage()
    }
  }
  if (!email || !email.includes('@')) {
    console.error('Missing --email=<address>.')
    usage()
  }
  return { email, force }
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32 — integer core, normalised to [0, 1))
// ---------------------------------------------------------------------------

function makeRng(seed: number): () => number {
  let state = seed | 0
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rng = makeRng(PRNG_SEED)

/** Inclusive integer in [min, max] — floor of a uniform pick, no float amounts. */
function pick(min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1))
}

function chance(probability: number): boolean {
  return rng() < probability
}

function choose<T>(items: readonly NonNullable<T>[]): NonNullable<T> {
  const value = items[pick(0, items.length - 1)]
  if (value === undefined) throw new Error('seed bug: empty choices pool')
  return value
}

// ---------------------------------------------------------------------------
// Money helpers — integer paise only (ADR-0005), never float math on amounts
// ---------------------------------------------------------------------------

/** Whole rupees → paise; guards the invariant the DB check would enforce. */
function rupees(amount: number): number {
  const minor = amount * 100
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > MAX_AMOUNT_MINOR) {
    throw new Error(`seed bug: invalid rupee amount ${String(amount)}`)
  }
  return minor
}

/** Adds odd paise (…₹549.45) on top of a whole-rupee base. */
function withPaise(base: number, paise: number): number {
  const minor = base + paise
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new Error(`seed bug: invalid paise amount ${String(minor)}`)
  }
  return minor
}

function assertDraftAmount(amountMinor: number): void {
  if (
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0 ||
    amountMinor > MAX_AMOUNT_MINOR
  ) {
    throw new Error(
      `seed bug: draft amount ${String(amountMinor)} is not valid paise`,
    )
  }
}

// ---------------------------------------------------------------------------
// Content pools — generic, no personal data; every note ≤ 500 chars
// ---------------------------------------------------------------------------

const GROCERY_NOTES = [
  'Vegetables and fruits',
  'Weekly grocery run',
  'Monthly staples stock-up',
  'Dairy, bread and eggs',
] as const

const TRANSPORT_NOTES = [
  'Auto to office',
  'Metro ride',
  'Cab to a client meeting',
] as const

const DELIVERY_NOTES = [
  'Dinner delivery',
  'Weekend lunch order',
  'Late-night order',
] as const

const RESTAURANT_NOTES = [
  'Team lunch',
  'Family dinner out',
  'Cafe with friends',
] as const

const SNACK_NOTES = ['Office canteen', 'Chai and snacks'] as const

const SHOPPING_NOTES = [
  'Festival sale order',
  'Home supplies',
  'Kitchen appliance',
] as const

const HEALTH_NOTES = [
  'Pharmacy — medicines',
  'Lab tests',
  'Doctor visit',
] as const

const MISC_NOTES = [
  'Misc household purchase',
  'Stationery',
  'Gift for a friend',
  'Haircut',
] as const

const ODD_PAISE = [25, 45, 50, 75, 99] as const
const DELIVERY_PAISE = [50, 90] as const

/** Categories the generator needs; a user without them aborts the run. */
const REQUIRED_CATEGORIES: ReadonlyArray<{
  kind: TransactionKind
  name: string
}> = [
  { kind: 'expense', name: 'Rent' },
  { kind: 'expense', name: 'Groceries' },
  { kind: 'expense', name: 'Transport' },
  { kind: 'expense', name: 'Utilities' },
  { kind: 'expense', name: 'Food & Dining' },
  { kind: 'expense', name: 'Shopping' },
  { kind: 'expense', name: 'Health' },
  { kind: 'expense', name: 'Subscriptions' },
  { kind: 'expense', name: 'Investments/SIP' },
  { kind: 'expense', name: 'Education' },
  { kind: 'expense', name: 'Travel' },
  { kind: 'expense', name: 'Other' },
  { kind: 'income', name: 'Salary' },
  { kind: 'income', name: 'Interest/Dividends' },
  { kind: 'income', name: 'Other' },
]

// ---------------------------------------------------------------------------
// Data generation
// ---------------------------------------------------------------------------

/**
 * Whole-rupee electricity amount by Indian season: Apr–Jun summer peaks,
 * Jul–Sep monsoon is moderate, the rest of the year is the low band.
 */
function seasonalElectricity(monthNum: number): number {
  if (monthNum >= 4 && monthNum <= 6) return rupees(pick(2200, 3400))
  if (monthNum >= 7 && monthNum <= 9) return rupees(pick(1200, 2000))
  return rupees(pick(700, 1400))
}

/**
 * All drafts for one calendar month. The month window ends at today, so the
 * current month holds month-to-date rows only (no future-dated demo data).
 */
function generateMonth(month: string, today: string, drafts: Draft[]): void {
  const { start, endExclusive } = monthRange(month)
  const days: string[] = []
  for (
    let day = start;
    day < endExclusive && day <= today;
    day = addDays(day, 1)
  ) {
    days.push(day)
  }
  if (days.length === 0) return

  const monthNum = Number(month.slice(5, 7))
  const at = (day: number): string => `${month}-${String(day).padStart(2, '0')}`
  const within = (day: number): boolean => at(day) <= today

  const add = (
    kind: TransactionKind,
    date: string,
    categoryName: string,
    amountMinor: number,
    tagNames: string[] = [],
    notes: string | null = null,
  ): void => {
    assertDraftAmount(amountMinor)
    if (!isIsoDate(date)) throw new Error(`seed bug: bad date ${date}`)
    drafts.push({
      kind,
      date,
      categoryName,
      amountMinor,
      tags: tagNames,
      notes,
    })
  }

  // --- fixed monthly commits ---------------------------------------------
  if (within(1)) {
    add(
      'income',
      at(1),
      'Salary',
      rupees(pick(118_000, 124_000)),
      ['monthly'],
      'Salary credit',
    )
  }
  if (within(5)) {
    add('expense', at(5), 'Rent', rupees(24_000), ['monthly'], 'Rent')
  }
  if (within(7)) {
    add(
      'expense',
      at(7),
      'Investments/SIP',
      rupees(10_000),
      ['monthly'],
      'Monthly SIP into an index fund',
    )
  }
  if (within(12)) {
    add(
      'expense',
      at(12),
      'Subscriptions',
      rupees(199),
      ['monthly'],
      'Streaming plan',
    )
  }
  if (within(15)) {
    add(
      'expense',
      at(15),
      'Utilities',
      seasonalElectricity(monthNum),
      [],
      'Electricity bill',
    )
  }
  if (within(18)) {
    add(
      'expense',
      at(18),
      'Utilities',
      rupees(799),
      ['monthly'],
      'Broadband plan',
    )
  }
  if (within(20) && chance(0.6)) {
    add(
      'expense',
      at(20),
      'Utilities',
      rupees(pick(150, 350)),
      [],
      'Water bill',
    )
  }
  // Interest credits land on the last day of every quarter month (Mar/Jun/Sep/Dec).
  const lastDay = addDays(endExclusive, -1)
  if (monthNum % 3 === 0 && lastDay <= today) {
    add(
      'income',
      lastDay,
      'Interest/Dividends',
      rupees(pick(1200, 2800)),
      [],
      'Savings account interest',
    )
  }

  // --- per-day streams ----------------------------------------------------
  for (const day of days) {
    const weekday = Temporal.PlainDate.from(day).dayOfWeek // 1 = Mon … 7 = Sun
    const isWeekday = weekday >= 1 && weekday <= 5

    if (isWeekday && chance(0.92)) {
      // Morning commute
      add(
        'expense',
        day,
        'Transport',
        rupees(pick(25, 90)),
        chance(0.08) ? ['commute'] : [],
        chance(0.2) ? choose(TRANSPORT_NOTES) : null,
      )
    }
    if (isWeekday && chance(0.7)) {
      // Evening ride back
      add(
        'expense',
        day,
        'Transport',
        rupees(pick(40, 140)),
        chance(0.08) ? ['commute'] : [],
      )
    }
    // Groceries twice a week (Wednesdays and Saturdays), occasional big stock-up
    if ((weekday === 3 || weekday === 6) && chance(0.95)) {
      const bigRun = chance(0.3)
      const base = rupees(bigRun ? pick(1200, 2800) : pick(300, 900))
      const amount = chance(0.15) ? withPaise(base, choose(ODD_PAISE)) : base
      add(
        'expense',
        day,
        'Groceries',
        amount,
        bigRun && chance(0.25) ? ['amazon'] : [],
        choose(GROCERY_NOTES),
      )
    }
    // Food delivery a couple of times over the weekend
    if (weekday >= 5 && chance(0.75)) {
      const base = rupees(pick(180, 650))
      const amount = chance(0.1)
        ? withPaise(base, choose(DELIVERY_PAISE))
        : base
      add(
        'expense',
        day,
        'Food & Dining',
        amount,
        [chance(0.6) ? 'swiggy' : 'zomato'],
        choose(DELIVERY_NOTES),
      )
    }
    // One sit-down restaurant visit most weeks
    if (weekday === 5 && chance(0.75)) {
      add(
        'expense',
        day,
        'Food & Dining',
        rupees(pick(500, 1800)),
        [],
        choose(RESTAURANT_NOTES),
      )
    }
    // Small canteen/snack spends a few weekdays a week
    if (isWeekday && chance(0.4)) {
      add(
        'expense',
        day,
        'Food & Dining',
        rupees(pick(30, 120)),
        [],
        choose(SNACK_NOTES),
      )
    }
  }

  // --- occasional outliers -------------------------------------------------
  for (let i = 0; i < 2; i++) {
    if (chance(0.72)) {
      add(
        'expense',
        choose(days),
        'Shopping',
        rupees(pick(1500, 9000)),
        chance(0.5) ? ['amazon'] : [],
        choose(SHOPPING_NOTES),
      )
    }
  }
  if (chance(0.6)) {
    add(
      'expense',
      choose(days),
      'Health',
      rupees(pick(150, 1200)),
      [],
      choose(HEALTH_NOTES),
    )
  }
  if (chance(0.4)) {
    add(
      'expense',
      choose(days),
      'Education',
      rupees(pick(2500, 15000)),
      [],
      'Online course fee',
    )
  }
  if (chance(0.35)) {
    add(
      'expense',
      choose(days),
      'Travel',
      rupees(pick(6000, 25000)),
      [],
      'Weekend trip booking',
    )
  }
  for (let i = 0; i < 4; i++) {
    if (chance(0.75)) {
      add(
        'expense',
        choose(days),
        'Other',
        rupees(pick(100, 600)),
        [],
        choose(MISC_NOTES),
      )
    }
  }
  if (chance(0.5)) {
    add(
      'income',
      choose(days),
      'Other',
      rupees(pick(500, 3000)),
      ['reimbursement'],
      'Expense reimbursement',
    )
  }
}

/**
 * Six calendar months ending with the current one (todayIn of the seed
 * zone). addMonths is anchored to the first of the current month, so year
 * ends roll over correctly.
 */
function seedMonths(today: string): string[] {
  const currentMonth = today.slice(0, 7)
  return [5, 4, 3, 2, 1, 0].map((back) =>
    addMonths(`${currentMonth}-01`, -back).slice(0, 7),
  )
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Create-revision diff in the exact shape the transactions service writes
 * (AC3.5 / ADR-0015): every field { before: null, after }. Kept in sync
 * with service.createDiff — the seed batches via the repo, so it cannot
 * call the private helper.
 */
function createRevisionDiff(
  values: Pick<
    NewTransaction,
    'kind' | 'amountMinor' | 'currency' | 'date' | 'categoryId' | 'notes'
  >,
  tagNames: string[],
): Record<string, { before: null; after: string | number | string[] | null }> {
  const snapshot = {
    kind: values.kind,
    amountMinor: values.amountMinor,
    currency: values.currency,
    date: values.date,
    categoryId: values.categoryId ?? null,
    notes: values.notes ?? null,
    tags: tagNames,
  }
  const diff: Record<
    string,
    { before: null; after: string | number | string[] | null }
  > = {}
  for (const [field, after] of Object.entries(snapshot)) {
    diff[field] = { before: null, after }
  }
  return diff
}

async function countRows(
  table:
    | typeof transactions
    | typeof tags
    | typeof budgets
    | typeof goalEntries
    | typeof savingsGoals,
  scope: Scope,
): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(table)
    .where(ownedFilter(table, scope))
  return rows[0]?.n ?? 0
}

// ---------------------------------------------------------------------------
// Budgets + goals (Phase 6 demo data) — written through the SERVICES so
// effective_from, revisions, entry signing and the terminal achieved state
// behave exactly as production. Amounts are integer-paise math on the
// seeded month-to-date spend: the states are deterministic, never random.
// ---------------------------------------------------------------------------

/** Paise → the raw decimal string the services' Zod schemas parse. */
function amountString(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new Error(`seed bug: invalid budget/goal amount ${String(minor)}`)
  }
  return `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, '0')}`
}

/** The STATUS WORD the budgets page shows, for the run summary. */
function statusWord(status: BudgetStatus): string {
  switch (status) {
    case 'over':
      return 'Over'
    case 'at_limit':
      return 'At limit'
    case 'warning':
      return 'Warning'
    default:
      return 'OK'
  }
}

/** Current month-to-date EXPENSE spend per category name, from the drafts. */
function monthSpendByCategory(
  drafts: Draft[],
  month: string,
): Map<string, number> {
  const spend = new Map<string, number>()
  for (const draft of drafts) {
    if (draft.kind !== 'expense' || !draft.date.startsWith(month)) continue
    spend.set(
      draft.categoryName,
      (spend.get(draft.categoryName) ?? 0) + draft.amountMinor,
    )
  }
  return spend
}

type BudgetSlot = 'over' | 'at_limit' | 'warning' | 'ok'

/**
 * The budget amount for one demo state, from that category's month-to-date
 * spend (integer paise only):
 * - over:     budget = ⌊4·spent/5⌋ → the spend is 125 % of it (Over — a
 *             real overrun; exactly-met would be At limit, not Over)
 * - at_limit: budget = spent      → exactly 100 % (At limit — AC8.2)
 * - warning:  budget = spent + ⌊spent/4⌋ → spent ≥ 80 % of it (Warning;
 *             exactly 80 % whenever the spend divides by 4)
 * - ok:       budget = spent × 2  → 50 %
 */
function budgetAmount(slot: BudgetSlot, spentMinor: number): number {
  const amount =
    slot === 'over'
      ? Math.max(1, Math.floor((spentMinor * 4) / 5))
      : slot === 'at_limit'
        ? spentMinor
        : slot === 'warning'
          ? spentMinor + Math.floor(spentMinor / 4)
          : spentMinor * 2
  if (
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    amount > MAX_AMOUNT_MINOR
  ) {
    throw new Error(`seed bug: budget amount left the safe range`)
  }
  return amount
}

interface SeededBudget {
  name: string
  statusWord: string
  budgetMinor: number
  spentMinor: number
  /** Extra run-summary note, e.g. a rollover budget's carried-in part. */
  periodNote?: string
}

/**
 * Budgets for the biggest expense categories of the CURRENT month (set via
 * setBudget, so the row carries effective_from = this month's first day and
 * a create revision). Categories without month-to-date spend are skipped —
 * early-month runs may then produce fewer than four budgets (logged).
 * `byKindAndName` is the seeded categories' `kind:name` → id map.
 */
async function seedBudgets(
  scope: Scope,
  byKindAndName: Map<string, string>,
  drafts: Draft[],
  currentMonth: string,
  now: Date,
): Promise<SeededBudget[]> {
  const slots: BudgetSlot[] = ['over', 'at_limit', 'warning', 'ok']
  const ranked = [...monthSpendByCategory(drafts, currentMonth).entries()]
    .filter(
      ([name, minor]) =>
        minor > 0 && byKindAndName.has(`expense:${name.toLowerCase()}`),
    )
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    // One extra rank: the fifth category becomes the rollover demo (BUD-01).
    .slice(0, slots.length + 1)
  if (ranked.length === 0) {
    throw new AppError(
      'VALIDATION',
      'No expense category has any spend in the current month yet — budgets need month-to-date spend to derive their demo amounts. Re-run a few days into the month.',
    )
  }
  if (ranked.length < 3) {
    console.log(
      `  note: only ${ranked.length} expense categories have month-to-date spend — seeding that many budgets (states may be incomplete).`,
    )
  }
  const seeded: SeededBudget[] = []
  for (const [index, [name, spentMinor]] of ranked.entries()) {
    const slot = slots[index]
    if (slot === undefined) continue
    const budgetMinor = budgetAmount(slot, spentMinor)
    // Each slot is named after the status it must produce — a self-check
    // that the demo really shows four distinct states.
    const status = budgetStatus(spentMinor, budgetMinor)
    if (status !== slot) {
      throw new Error(
        `seed bug: budget slot "${slot}" for ${name} computes status "${status}"`,
      )
    }
    await setBudget(
      scope,
      {
        categoryId: byKindAndName.get(`expense:${name.toLowerCase()}`)!,
        amount: amountString(budgetMinor),
        month: currentMonth,
      },
      now,
    )
    seeded.push({
      name,
      budgetMinor,
      spentMinor,
      statusWord: statusWord(status),
    })
  }

  // BUD-01: the fifth-ranked category carries forward, with a small typed
  // opening carry so the month card shows the allowance breakdown. Fresh or
  // --force runs always see an empty history, so the row starts its run.
  const rollover = ranked[slots.length]
  if (rollover) {
    const [name, spentMinor] = rollover
    const baseMinor = budgetAmount('ok', spentMinor) // spend at 50 % of base
    const openingMinor = 200_000 // ₹2,000 — a small, visible demo carry
    const allowance = sumMinor(baseMinor, openingMinor)
    const status = budgetStatus(spentMinor, allowance)
    if (status !== 'ok') {
      throw new Error(
        `seed bug: rollover budget for ${name} computes status "${status}"`,
      )
    }
    await setBudget(
      scope,
      {
        categoryId: byKindAndName.get(`expense:${name.toLowerCase()}`)!,
        amount: amountString(baseMinor),
        month: currentMonth,
        periodKind: 'rollover',
        openingCarry: amountString(openingMinor),
      },
      now,
    )
    seeded.push({
      name,
      budgetMinor: allowance,
      spentMinor,
      statusWord: statusWord(status),
      periodNote: `carries forward, ${formatMoney(openingMinor, DEFAULT_CURRENCY)} carried in`,
    })
  } else {
    console.log(
      '  note: fewer than five spending categories — no rollover demo budget seeded.',
    )
  }
  return seeded
}

interface GoalEntryPlan {
  /** Months back from the current month (0 = this one). */
  monthsBack: number
  day: number
  kind: 'add' | 'withdraw'
  amountMinor: number
  note: string
}

interface GoalPlan {
  name: string
  targetMinor: number
  targetDate: string
  entries: GoalEntryPlan[]
  achieve: boolean
}

/**
 * Fixed goal plans for the seeded user (AC11.1–AC11.3): entries are plain
 * dated amounts — they NEVER create transactions, so they may span the same
 * six months without touching the ledger. Dates that would fall after
 * today are skipped (no future-dated demo data).
 */
function goalPlans(currentMonth: string): GoalPlan[] {
  const monthAt = (monthsBack: number): string =>
    `${addMonths(`${currentMonth}-01`, -monthsBack).slice(0, 7)}-01`
  return [
    {
      // Steady saver: small monthly top-ups far from the deadline — on track.
      name: 'Emergency fund',
      targetMinor: rupees(240_000),
      targetDate: monthAt(-18),
      entries: [
        ...[5, 4, 3, 2, 1, 0].map((monthsBack): GoalEntryPlan => ({
          monthsBack,
          day: 10,
          kind: 'add',
          amountMinor: rupees(5_000),
          note: 'Monthly top-up',
        })),
        {
          monthsBack: 2,
          day: 22,
          kind: 'withdraw',
          amountMinor: rupees(2_500),
          note: 'Dipped in for a car repair',
        },
      ],
      achieve: false,
    },
    {
      // Behind: a big target four months out with a lumpier history — the
      // required monthly saving is meaningful (₹1,62,500/month at seed time).
      name: 'Car down payment',
      targetMinor: rupees(800_000),
      targetDate: monthAt(-4),
      entries: [
        {
          monthsBack: 4,
          day: 12,
          kind: 'add',
          amountMinor: rupees(60_000),
          note: 'Initial lump sum',
        },
        {
          monthsBack: 3,
          day: 10,
          kind: 'add',
          amountMinor: rupees(45_000),
          note: 'Monthly saving',
        },
        {
          monthsBack: 2,
          day: 10,
          kind: 'add',
          amountMinor: rupees(30_000),
          note: 'Monthly saving',
        },
        {
          monthsBack: 1,
          day: 10,
          kind: 'add',
          amountMinor: rupees(15_000),
          note: 'Monthly saving',
        },
      ],
      achieve: false,
    },
    {
      // Done: fully funded and marked achieved (terminal state). The target
      // date is the current month's last day — reached ahead of deadline.
      name: 'Goa trip',
      targetMinor: rupees(40_000),
      targetDate: addDays(monthAt(-1), -1),
      entries: [
        {
          monthsBack: 5,
          day: 15,
          kind: 'add',
          amountMinor: rupees(25_000),
          note: 'Flights booked',
        },
        {
          monthsBack: 2,
          day: 15,
          kind: 'add',
          amountMinor: rupees(15_000),
          note: 'Final top-up',
        },
      ],
      achieve: true,
    },
  ]
}

/**
 * Writes the demo goals (create → dated entries → optional terminal
 * achieve) through the goals service, so revisions, entry signing and the
 * status lifecycle match production exactly.
 */
async function seedGoals(
  scope: Scope,
  currentMonth: string,
  today: string,
  now: Date,
): Promise<{
  goals: Array<{ name: string; achieved: boolean }>
  entries: number
}> {
  let entryCount = 0
  const created: Array<{ name: string; achieved: boolean }> = []
  const plans = goalPlans(currentMonth)
  for (const plan of plans) {
    const goal = await createGoal(
      scope,
      {
        name: plan.name,
        target: amountString(plan.targetMinor),
        targetDate: plan.targetDate,
      },
      now,
    )
    let goalEntryIndex = 0
    for (const entry of plan.entries) {
      const date = `${addMonths(`${currentMonth}-01`, -entry.monthsBack).slice(0, 7)}-${String(entry.day).padStart(2, '0')}`
      if (date > today) continue // month-to-date only — never future-dated
      const input = {
        goalId: goal.id,
        amount: amountString(entry.amountMinor),
        date,
        note: entry.note,
      }
      goalEntryIndex += 1
      const updated =
        entry.kind === 'add'
          ? await addGoalEntry(scope, input, now)
          : await withdrawGoalEntry(scope, input, now)
      if (updated.entryCount !== goalEntryIndex) {
        throw new Error('seed bug: goal entry did not register')
      }
    }
    entryCount += goalEntryIndex
    if (plan.achieve) {
      await achieveGoal(scope, { id: goal.id }, now)
    }
    created.push({ name: plan.name, achieved: plan.achieve })
  }
  return { goals: created, entries: entryCount }
}

async function main(): Promise<void> {
  const startedAt = Date.now()
  const { email, force } = parseArgs()

  const found = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)
  const user = found[0]
  if (!user) {
    throw new AppError(
      'NOT_FOUND',
      `No account found for ${email}. Sign up once via the app (pnpm dev → /signup) — the seed never creates users, so Better Auth stays the only writer of auth rows.`,
    )
  }
  const scope: Scope = { userId: user.id }

  // Overwrite guard: refuse loudly; --force wipes ONLY this user's ledger.
  const existing = await countRows(transactions, scope)
  if (existing > OVERWRITE_THRESHOLD && !force) {
    throw new AppError(
      'CONFLICT',
      `This user already has ${existing} transactions. Re-run with --force to delete THIS user's transactions (and their tag links) first — categories, tags and revision history are kept.`,
    )
  }
  if (force) {
    const deleted = await db.transaction(async (tx) => {
      const links = await tx
        .delete(transactionTags)
        .where(ownedFilter(transactionTags, scope))
        .returning({ id: transactionTags.id })
      const rows = await tx
        .delete(transactions)
        .where(ownedFilter(transactions, scope))
        .returning({ id: transactions.id })
      // Phase 6 demo data is replaced too: entries first (RESTRICT FK),
      // then goals, then budgets. Revision history stays (append-only).
      const goneEntries = await tx
        .delete(goalEntries)
        .where(ownedFilter(goalEntries, scope))
        .returning({ id: goalEntries.id })
      const goneGoals = await tx
        .delete(savingsGoals)
        .where(ownedFilter(savingsGoals, scope))
        .returning({ id: savingsGoals.id })
      const goneBudgets = await tx
        .delete(budgets)
        .where(ownedFilter(budgets, scope))
        .returning({ id: budgets.id })
      return {
        links: links.length,
        rows: rows.length,
        budgets: goneBudgets.length,
        goals: goneGoals.length,
        entries: goneEntries.length,
      }
    })
    console.log(
      `--force: removed ${deleted.rows} transactions, ${deleted.links} tag links, ` +
        `${deleted.budgets} budgets, ${deleted.goals} goals and ${deleted.entries} goal entries ` +
        `for this user only (tags, categories and revision history kept).`,
    )
  }

  // Categories: cross-feature read goes through the categories service;
  // archived seeds stay valid for transactions, so include them.
  const allCategories = await listCategories(scope, { includeArchived: true })
  const byKindAndName = new Map<string, string>()
  for (const category of allCategories) {
    byKindAndName.set(
      `${category.kind}:${category.name.toLowerCase()}`,
      category.id,
    )
  }
  const missing = REQUIRED_CATEGORIES.filter(
    (required) =>
      !byKindAndName.has(`${required.kind}:${required.name.toLowerCase()}`),
  ).map((required) => `${required.kind}:${required.name}`)
  if (missing.length > 0) {
    throw new AppError(
      'NOT_FOUND',
      `This user is missing required categories: ${missing.join(', ')}. Sign up a fresh account (the 18 defaults come with sign-up) or recreate the seeds before seeding.`,
    )
  }

  // Generate everything first — no DB writes until the whole plan exists.
  const today = todayIn(SEED_TIME_ZONE, new Date())
  const drafts: Draft[] = []
  const months = seedMonths(today)
  for (const month of months) {
    generateMonth(month, today, drafts)
  }

  const tagsBefore = await countRows(tags, scope)
  const perMonth: MonthStats[] = []
  const totals: Totals = {
    expenseRows: 0,
    expenseMinor: 0,
    incomeRows: 0,
    incomeMinor: 0,
  }
  const tagNamesUsed = new Set<string>()
  const now = new Date()

  // ONE transaction per month: ~70 rows × 4 statements commit atomically.
  for (const month of months) {
    const monthDrafts = drafts.filter((draft) => draft.date.startsWith(month))
    if (monthDrafts.length === 0) continue
    await db.transaction(async (tx) => {
      for (const draft of monthDrafts) {
        const categoryId = byKindAndName.get(
          `${draft.kind}:${draft.categoryName.toLowerCase()}`,
        )
        if (!categoryId) {
          throw new Error(
            `seed bug: no ${draft.kind} category named ${draft.categoryName}`,
          )
        }
        const values: NewTransaction = {
          id: crypto.randomUUID(),
          kind: draft.kind,
          amountMinor: draft.amountMinor,
          currency: DEFAULT_CURRENCY,
          date: draft.date,
          categoryId,
          notes: draft.notes,
          createdAt: now,
          updatedAt: now,
        }
        const row = await txnRepo.insertTransaction(scope, values, tx)
        let tagRows: TagRow[] = []
        if (draft.tags.length > 0) {
          // Case-insensitive per-user find-or-create (same path the service uses).
          tagRows = await txnRepo.findOrCreateTagsByName(scope, draft.tags, tx)
          await txnRepo.setTransactionTags(
            scope,
            row.id,
            tagRows.map((tag) => tag.id),
            tx,
          )
          for (const name of draft.tags) tagNamesUsed.add(name)
        }
        await txnRepo.writeRevision(
          scope,
          {
            entityType: TRANSACTION_ENTITY,
            entityId: row.id,
            action: 'create',
            diff: createRevisionDiff(
              values,
              tagRows.map((tag) => tag.name),
            ),
            createdAt: now,
          },
          tx,
        )
        if (draft.kind === 'expense') {
          totals.expenseRows += 1
          totals.expenseMinor += draft.amountMinor
        } else {
          totals.incomeRows += 1
          totals.incomeMinor += draft.amountMinor
        }
      }
    })
    perMonth.push({ month, rows: monthDrafts.length })
  }

  const tagsAfter = await countRows(tags, scope)
  const durationMs = Date.now() - startedAt

  // Budgets and goals (Phase 6 demo data). Without --force an existing set
  // is never duplicated — budgets upsert, goals have no natural key.
  const currentMonth = months[months.length - 1]!
  const existingBudgets = await countRows(budgets, scope)
  const existingGoals = await countRows(savingsGoals, scope)
  let budgetSummary: string
  let goalSummary: string
  if (!force && (existingBudgets > 0 || existingGoals > 0)) {
    budgetSummary =
      `skipped — this user already has ${existingBudgets} budget(s); ` +
      're-run with --force to replace'
    goalSummary =
      `skipped — this user already has ${existingGoals} goal(s); ` +
      're-run with --force to replace'
  } else {
    const seededBudgets = await seedBudgets(
      scope,
      byKindAndName,
      drafts,
      currentMonth,
      now,
    )
    const seededGoals = await seedGoals(scope, currentMonth, today, now)
    budgetSummary =
      `${seededBudgets.length} created for ${currentMonth} — ` +
      seededBudgets
        .map(
          (budget) =>
            `${budget.name} ${budget.statusWord}` +
            (budget.periodNote ? `, ${budget.periodNote}` : '') +
            ` (${formatMoney(budget.budgetMinor, DEFAULT_CURRENCY)} budget vs ` +
            `${formatMoney(budget.spentMinor, DEFAULT_CURRENCY)} spent)`,
        )
        .join(', ')
    goalSummary =
      `${seededGoals.goals.length} created ` +
      `(${seededGoals.goals.filter((goal) => goal.achieved).length} achieved), ` +
      `${seededGoals.entries} entries — ` +
      seededGoals.goals.map((goal) => goal.name).join(', ')
  }

  // Compact summary — per-month row counts, per-kind totals, tag stats.
  console.log('db:seed — demo data written')
  for (const stat of perMonth) {
    console.log(`  ${stat.month}: ${stat.rows} rows`)
  }
  console.log(
    `  total: ${totals.expenseRows + totals.incomeRows} rows · ` +
      `expense ${formatMoney(totals.expenseMinor, DEFAULT_CURRENCY)} (${totals.expenseRows}) · ` +
      `income ${formatMoney(totals.incomeMinor, DEFAULT_CURRENCY)} (${totals.incomeRows})`,
  )
  console.log(
    `  tags: ${tagNamesUsed.size} used, ${tagsAfter - tagsBefore} new this run ` +
      `(${[...tagNamesUsed].sort().join(', ')})`,
  )
  console.log(`  budgets: ${budgetSummary}`)
  console.log(`  goals: ${goalSummary}`)
  console.log(`  duration: ${durationMs}ms`)
}

try {
  await main()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`db:seed failed: ${message}`)
  process.exitCode = 1
} finally {
  await pool.end()
}
