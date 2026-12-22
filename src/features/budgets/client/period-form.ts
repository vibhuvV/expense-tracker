/**
 * Client-side period helpers for the budget dialog and card (BUD-01 task
 * 4.7): pure functions, no React, unit-testable directly. They COMPOSE
 * display text and defaults from figures that are already on the wire —
 * the allowance itself is always the server's fold (plan decision D4/D7),
 * never recomputed here.
 *
 * CALENDAR DEFAULTS — a CLIENT-OWNED convenience, not a mirror of the
 * server: these anchor on the VIEWED month so the live dialog shows where
 * a switch lands. The server bounds every request (month ≥ current, and
 * D5/D6 defaults of its own when a caller omits the month); the dialog
 * always sends an explicit month, so the two never disagree on a save.
 * Arithmetic is integer-only through src/lib/money.
 */
import { formatMonthHeading } from '../../../components/format'
import { shiftMonth } from '../../../lib/dates'
import { formatMoney, mulDivRound, sumMinor } from '../../../lib/money'

import type { BudgetPeriodKind } from '../contracts'

/**
 * D5: a period switch applies from the month AFTER the viewed one — a
 * period changed mid-month has ambiguous carry. D6 refines annual: it
 * defaults to the first January strictly after the viewed month (in
 * December that is also the next month); choosing the current year stays
 * a deliberate pick of a January option.
 */
export function defaultPeriodMonth(
  periodKind: BudgetPeriodKind,
  viewedMonth: string,
): string {
  return periodKind === 'annual'
    ? `${String(Number(viewedMonth.slice(0, 4)) + 1).padStart(4, '0')}-01`
    : shiftMonth(viewedMonth, 1)
}

/**
 * The "Applies from" select's options: `count` months from `firstMonth`,
 * always extended to include `mustInclude` (a viewed month years ahead via
 * the URL must stay selectable). Ordered, deduplicated `YYYY-MM` strings.
 */
export function budgetMonthOptions(
  firstMonth: string,
  mustInclude: string,
  count = 24,
): string[] {
  const last =
    mustInclude > shiftMonth(firstMonth, count - 1)
      ? mustInclude
      : shiftMonth(firstMonth, count - 1)
  const months: string[] = []
  for (let month = firstMonth; month <= last; month = shiftMonth(month, 1)) {
    months.push(month)
  }
  return months
}

/**
 * Whether the dialog should show the opening carry-in field: it belongs
 * only to a month that STARTS a carry-forward run — no live rollover row
 * governs the month before. The caller also gates on the rollover period;
 * this helper answers the run-start question alone. The month payload
 * shows just the viewed month's row, so the one case the client can PROVE
 * is mid-run is editing a rollover row and moving exactly one month
 * forward (the month before the chosen one is then the viewed month,
 * governed by this very row). Every other rollover choice shows the field
 * with its help text — the server re-validates and its field error lands
 * next to the field.
 */
export function openingCarryVisible(input: {
  editing: boolean
  /** The period kind of the row governing the viewed month (edit mode). */
  budgetPeriodKind?: BudgetPeriodKind
  viewedMonth: string
  chosenMonth: string
}): boolean {
  return !(
    input.editing &&
    input.budgetPeriodKind === 'rollover' &&
    input.chosenMonth === shiftMonth(input.viewedMonth, 1)
  )
}

export interface BudgetPreviewInput {
  periodKind: BudgetPeriodKind
  /** The configured limit, already parsed to paise (the caller's field). */
  amountMinor: number
  /** The typed opening carry-in (rollover only; 0 otherwise). */
  openingCarryMinor: number
  /** The month the change applies from (`YYYY-MM`). */
  month: string
  currency: string
  /**
   * Spend already recorded this year, for an annual preview — the wire's
   * annual `spentMinor` (year to date). Absent when the client cannot know
   * it (a fresh switch to annual has no year fold client-side).
   */
  yearToDate?: { year: string; spentMinor: number }
}

/**
 * The dialog's live preview sentence (plan §Readers, Budget dialog):
 * what the allowance would be from the chosen month assuming no further
 * spend — the carry shown is exactly the typed opening carry, never an
 * invented fold. Annual names the about-a-month funding figure with the
 * same integer-exact ÷12 rounding as the server (mulDivRound).
 */
export function budgetPreviewLine(input: BudgetPreviewInput): string {
  const from = `From ${formatMonthHeading(input.month)}`
  const monthly = formatMoney(input.amountMinor, input.currency)
  switch (input.periodKind) {
    case 'monthly':
      return `${from}: ${monthly} a month = ${monthly} allowance.`
    case 'rollover': {
      const allowance = formatMoney(
        sumMinor(input.amountMinor, input.openingCarryMinor),
        input.currency,
      )
      return `${from}: ${monthly} a month + ${formatMoney(input.openingCarryMinor, input.currency)} carried in = ${allowance} allowance.`
    }
    case 'annual': {
      const about = formatMoney(
        mulDivRound(input.amountMinor, 1, 12),
        input.currency,
      )
      const soFar = input.yearToDate
        ? ` ${formatMoney(input.yearToDate.spentMinor, input.currency)} is already spent in ${input.yearToDate.year} (year to date).`
        : ''
      return `${from}: ${monthly} for the year — about ${about} a month.${soFar}`
    }
  }
}

/**
 * A percentage for DISPLAY only (integer, nearest) — state and status
 * never depend on it (AC8.2's rule: thresholds are decided on paise).
 * Float arithmetic is deliberate here, exactly like the coverage figure's
 * display fraction: a display percentage must never throw (exact integer
 * scaling can overflow past 2^53 at absurd magnitudes), and rounding for
 * DISPLAY is not money arithmetic. `whole` of zero yields 0.
 */
export function integerPercent(part: number, whole: number): number {
  if (whole <= 0) return 0
  return Math.round((part / whole) * 100)
}
