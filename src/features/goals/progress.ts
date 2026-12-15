/**
 * Pure progress math for savings goals (task 6.3, AC11.1). No SQL, no
 * framework — unit-testable directly (tests/unit/goals/progress.test.ts).
 *
 * Money stays integer paise (ADR-0005); the required-monthly-saving divide
 * is an integer ceiling, never a float. Ratios (progress percent) may be
 * floats — the UI rounds them for display only.
 */

/**
 * The share of the target already saved: `saved / target` as a float
 * (0.25 = 25 %). Negative when withdrawals outweigh deposits; the target is
 * always > 0 (database check), so there is no divide-by-zero.
 */
export function goalProgressFraction(
  savedMinor: number,
  targetMinor: number,
): number {
  return savedMinor / targetMinor
}

/** Month index of a `YYYY-MM` (or `YYYY-MM-DD`) string: year×12 + month. */
function monthIndex(month: string): number {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7))
}

/**
 * The integer paise to save per month to reach the target by its date —
 * `ceil(remaining / months-left)`, computed without floats:
 * `floor((remaining + monthsLeft − 1) / monthsLeft)` on safe integers.
 *
 * months-left is the CALENDAR-MONTH difference between today's month and
 * the target's month (e.g. today 2026-12-14 → target 2027-01-15 leaves 1
 * month; target 2027-12-01 leaves 12).
 *
 * DOCUMENTED DIVIDE-BY-ZERO BEHAVIOUR: returns `null` when the goal has no
 * target date AND when the target date is TODAY or in the past — no full
 * month remains, so a per-month amount is meaningless (the UI says the
 * target date has passed instead of showing a number). Returns 0 once the
 * goal is fully funded (remaining ≤ 0), regardless of the date.
 */
export function requiredMonthlySavingMinor(input: {
  targetMinor: number
  savedMinor: number
  targetDate: string | null
  today: string
}): number | null {
  const remaining = input.targetMinor - input.savedMinor
  if (remaining <= 0) return 0
  if (!input.targetDate) return null
  const monthsLeft = monthIndex(input.targetDate) - monthIndex(input.today)
  if (monthsLeft <= 0) return null // target date is today or past
  return Math.floor((remaining + monthsLeft - 1) / monthsLeft)
}
