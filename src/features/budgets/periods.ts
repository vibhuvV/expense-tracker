/**
 * The pure period fold (BUD-01, task 4.3, plan §The pure fold): derives a
 * category's budget allowance for one viewed month from its row history
 * and per-month spend. No SQL, no framework — derived on read (plan
 * decision D4), nothing stored, unit-testable without a database.
 *
 * MODEL (plan §Model):
 * - `monthly` resets every month; `rollover` carries positive remainder
 *   forward inside a contiguous RUN of rollover months; `annual` covers a
 *   calendar year with year-to-date spend and nothing carried.
 * - A run starts at the first month whose GOVERNING row (the greatest
 *   effective_from ≤ that month, never an archived one — the same rule
 *   listEffectiveForMonth applies) is rollover after a month governed by
 *   nothing or by another period. Archived rows are dropped before the
 *   walk (ADR-0015): the last live row keeps governing the months it
 *   covered, so a run CONTINUES across a mid-run archived row — a run
 *   begins only where no live row governs before it, and months before
 *   the run never contribute.
 * - The run's FIRST row supplies the explicit opening carry-in; mid-run
 *   rows never re-open it (their opening column is kept 0 by the service).
 * - Per month of a run: allowance = carry-in + base; carry-out =
 *   max(0, allowance − spend), clipped to the row's cap. Only positive
 *   remainder carries; a deficit shows in that month and the next month
 *   starts from zero.
 * - An annual row governing the viewed month counts spend from 1 January
 *   through the end of the viewed month — including months before the row
 *   existed (D6) — against the limit itself; no cap, nothing carries.
 *
 * ARITHMETIC AND CALENDAR (ADR-0005/0006): integer paise only; every sum
 * goes through sumMinor so an overflow throws instead of silently rounding
 * (nothing is capped silently — an unreasonable history fails loudly).
 * Months are walked with shiftMonth; no JS Date, no floats, ever.
 *
 * CURRENCY (ADR-0005): the fold is per currency — rows and spend arrive
 * already filtered to ONE currency, and rows of any other currency are
 * refused rather than mixed.
 */
import { shiftMonth } from '../../lib/dates'
import { mulDivRound, sumMinor } from '../../lib/money'

import type { BudgetPeriodKind } from './contracts'

/** One budget row as the fold reads it (the caller's row history; archived
 * rows may appear but never govern — they are dropped before the walk). */
export interface BudgetPeriodRow {
  /** First day of the month this row governs (ISO `YYYY-MM-DD`). */
  effectiveFrom: string
  currency: string
  /** The configured limit — the period's base (integer paise). */
  amountMinor: number
  periodKind: BudgetPeriodKind
  /** Explicit opening carry-in; only ever non-zero on a run's first row. */
  openingCarryMinor: number
  /** Ceiling on what a rollover month may carry out; null = uncapped. */
  carryCapMinor: number | null
  /** ADR-0015 soft removal — an archived row never governs a month. */
  archived: boolean
}

/** One month's signed spend for the category, in the fold's currency. */
export interface BudgetPeriodSpend {
  /** `YYYY-MM`. */
  month: string
  /** Signed consumption — a refund month is negative (integer paise). */
  spentMinor: number
}

/** The period fields the wire needs for the viewed month (plan §Contracts,
 * decision D7: `budgetMinor` IS the allowance the status is computed
 * against; the other fields carry the parts). */
export interface BudgetPeriodMonth {
  periodKind: BudgetPeriodKind
  /** The configured limit of the row governing the viewed month. */
  baseMinor: number
  /** The allowance: monthly → base; rollover → carry-in + base; annual → base. */
  budgetMinor: number
  /** Unused allowance brought in: 0 for monthly and annual. */
  carryInMinor: number
  /** The viewed month's spend; year to date for annual. */
  spentMinor: number
  /** What flows to the next month; null when the period carries nothing. */
  carriesOutMinor: number | null
  /** Annual only: 1–12, the viewed month's number in its year. */
  annualMonthsElapsed: number | null
  /** Annual only: limit ÷ 12, rounded to the paisa. */
  monthlyFundingMinor: number | null
}

export interface FoldBudgetPeriodInput {
  /** The viewed month, as its first day (ISO `YYYY-MM-DD`). */
  viewedMonth: string
  /** The ONE currency of the rows and spend — never mixed (ADR-0005). */
  currency: string
  /** The category's rows up to the viewed month, archived included. */
  rows: ReadonlyArray<BudgetPeriodRow>
  /** The category's spend per month in `currency` (months may be missing). */
  spend: ReadonlyArray<BudgetPeriodSpend>
}

/** A strict first-of-month `YYYY-MM-DD` (the shape the DB constraint
 * already enforces on effective_from — the fold refuses anything else). */
const FIRST_OF_MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])-01$/
const MONTH_KEY_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/

/**
 * Folds the row history and per-month spend into the viewed month's period
 * fields. Returns null when no live row governs the viewed month (the
 * caller then treats the category as unbudgeted, as listEffectiveForMonth
 * would).
 */
export function foldBudgetPeriod(
  input: FoldBudgetPeriodInput,
): BudgetPeriodMonth | null {
  const { viewedMonth, currency, rows, spend } = input
  if (!FIRST_OF_MONTH_PATTERN.test(viewedMonth)) {
    throw new RangeError(
      `viewedMonth must be a month's first day (YYYY-MM-01), got: ${JSON.stringify(viewedMonth)}`,
    )
  }

  // The spend map is built eagerly so malformed or duplicated months are
  // caught before any arithmetic happens.
  const spendByMonth = new Map<string, number>()
  for (const entry of spend) {
    if (!MONTH_KEY_PATTERN.test(entry.month)) {
      throw new RangeError(
        `spend month must be "YYYY-MM", got: ${JSON.stringify(entry.month)}`,
      )
    }
    if (!Number.isSafeInteger(entry.spentMinor)) {
      throw new RangeError(
        `spend for ${entry.month} is not a safe integer: ${String(entry.spentMinor)}`,
      )
    }
    if (spendByMonth.has(entry.month)) {
      throw new RangeError(`duplicate spend month: ${entry.month}`)
    }
    spendByMonth.set(entry.month, entry.spentMinor)
  }

  // Every row is validated before anything is dropped — malformed shape or
  // a mixed currency is a caller bug and fails loudly even in rows a later
  // filter would ignore. Rows after the viewed month cannot influence it
  // and are then dropped; archived rows stay out of the governing walk.
  for (const r of rows) assertRowWellFormed(r, currency)
  const live = rows
    .filter((r) => !r.archived && r.effectiveFrom <= viewedMonth)
    .sort((a, b) =>
      a.effectiveFrom < b.effectiveFrom
        ? -1
        : a.effectiveFrom > b.effectiveFrom
          ? 1
          : 0,
    )
  if (live.length === 0) return null

  // Walk month by month from the earliest live row to the viewed month,
  // carrying only inside the current rollover run. `governing` is the row
  // with the greatest effective_from ≤ the walked month (listEffectiveForMonth's
  // rule); the pointer only moves forward as months advance.
  const viewedKey = viewedMonth.slice(0, 7)
  let governing: BudgetPeriodRow | undefined
  let nextRow = 0
  let carry = 0
  let inRun = false
  let month = live[0]!.effectiveFrom.slice(0, 7)
  for (;;) {
    while (
      nextRow < live.length &&
      live[nextRow]!.effectiveFrom <= `${month}-01`
    ) {
      governing = live[nextRow]!
      nextRow += 1
    }

    if (!governing || governing.periodKind !== 'rollover') {
      // A gap or a non-rollover month: any run has ended, nothing carries.
      inRun = false
      carry = 0
    } else if (!inRun) {
      // First month of a new run: its row's explicit opening carry applies.
      inRun = true
      carry = governing.openingCarryMinor
    }

    if (month === viewedKey) break

    if (governing?.periodKind === 'rollover') {
      const allowance = sumMinor(carry, governing.amountMinor)
      carry = carryOut(
        allowance,
        spendByMonth.get(month) ?? 0,
        governing.carryCapMinor,
      )
    }
    month = shiftMonth(month, 1)
  }

  return monthResult(month, governing, carry, spendByMonth)
}

/* --------------------------------------------------------------------- *
 * Helpers
 * --------------------------------------------------------------------- */

/** Range and shape guards on one row — fail loudly rather than miscompute. */
function assertRowWellFormed(row: BudgetPeriodRow, currency: string): void {
  if (!FIRST_OF_MONTH_PATTERN.test(row.effectiveFrom)) {
    throw new RangeError(
      `row effectiveFrom must be a month's first day (YYYY-MM-01), got: ${JSON.stringify(row.effectiveFrom)}`,
    )
  }
  if (row.currency !== currency) {
    throw new RangeError(
      `fold is per currency: row is ${row.currency}, fold is ${currency}`,
    )
  }
  if (!Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0) {
    throw new RangeError(
      `row amount must be a positive safe integer, got ${String(row.amountMinor)}`,
    )
  }
  if (
    !Number.isSafeInteger(row.openingCarryMinor) ||
    row.openingCarryMinor < 0
  ) {
    throw new RangeError(
      `row opening carry must be a non-negative safe integer, got ${String(row.openingCarryMinor)}`,
    )
  }
  if (
    row.carryCapMinor !== null &&
    (!Number.isSafeInteger(row.carryCapMinor) || row.carryCapMinor <= 0)
  ) {
    throw new RangeError(
      `row carry cap must be null or a positive safe integer, got ${String(row.carryCapMinor)}`,
    )
  }
}

/** max(0, allowance − spend), clipped to the cap when one is set. */
function carryOut(
  allowance: number,
  spentMinor: number,
  cap: number | null,
): number {
  const remainder = sumMinor(allowance, -spentMinor)
  const positive = Math.max(0, remainder)
  return cap === null ? positive : Math.min(positive, cap)
}

/** The viewed month's result from its governing row and the walked carry. */
function monthResult(
  month: string,
  governing: BudgetPeriodRow | undefined,
  carryInMinor: number,
  spendByMonth: Map<string, number>,
): BudgetPeriodMonth | null {
  if (!governing) return null // unreachable while a live row exists; honest anyway
  if (governing.periodKind === 'annual') {
    // The calendar year containing the viewed month, from January (D6):
    // every month of the year counts, even before the row existed.
    const year = month.slice(0, 4)
    const elapsed = Number(month.slice(5, 7))
    let yearToDate = 0
    for (let m = 1; m <= elapsed; m += 1) {
      yearToDate = sumMinor(
        yearToDate,
        spendByMonth.get(`${year}-${String(m).padStart(2, '0')}`) ?? 0,
      )
    }
    return {
      periodKind: 'annual',
      baseMinor: governing.amountMinor,
      budgetMinor: governing.amountMinor,
      carryInMinor: 0,
      spentMinor: yearToDate,
      carriesOutMinor: null,
      annualMonthsElapsed: elapsed,
      monthlyFundingMinor: mulDivRound(governing.amountMinor, 1, 12),
    }
  }
  if (governing.periodKind === 'monthly') {
    return {
      periodKind: 'monthly',
      baseMinor: governing.amountMinor,
      budgetMinor: governing.amountMinor,
      carryInMinor: 0,
      spentMinor: spendByMonth.get(month) ?? 0,
      carriesOutMinor: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
    }
  }
  const spentMinor = spendByMonth.get(month) ?? 0
  const allowance = sumMinor(carryInMinor, governing.amountMinor)
  return {
    periodKind: 'rollover',
    baseMinor: governing.amountMinor,
    budgetMinor: allowance,
    carryInMinor,
    spentMinor,
    carriesOutMinor: carryOut(allowance, spentMinor, governing.carryCapMinor),
    annualMonthsElapsed: null,
    monthlyFundingMinor: null,
  }
}
