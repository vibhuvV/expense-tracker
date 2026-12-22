/**
 * Pure DTO assembly for the budgets month view (task 6.1, AC8.2/AC8.5/
 * AC8.6). The SQL layer hands over ALREADY-AGGREGATED rows (spent summed
 * by PostgreSQL with `SUM(amount_minor)::bigint` — ADR-0005); this module
 * pairs each effective budget row with its spend, derives the status and
 * its reason via status.ts, and classifies the unbudgeted categories. No
 * SQL, no framework — every function here is unit-testable without a
 * database.
 *
 * AC8.6: archived categories never appear here (the SQL layer filters them
 * out on both lists); an archived BUDGET row is likewise never effective.
 */
import { sumMinor } from '../../lib/money'
import type {
  BudgetCoverage,
  BudgetMonth,
  BudgetProgress,
  UnbudgetedCategory,
} from './schema'
import type { BudgetPeriodKind } from './contracts'
import type { BudgetPeriodMonth } from './periods'
import { budgetReason, budgetStatus } from './status'

/** One effective budget row joined with its category's display snapshot. */
export interface BudgetRowLike {
  id: string
  categoryId: string
  currency: string
  amountMinor: number
  effectiveFrom: string
  categoryName: string
  categoryColor: string
  categoryIcon: string
  /** The category's fixed/variable flag (AC2.7) — drives the at-limit wording. */
  categoryIsFixed: boolean
  /** BUD-01: the row's own period settings, mirrored onto the wire so the
   * edit dialog can prefill them (the fold carries the derived carry, not
   * the stored knobs). Monthly rows always carry 0/null (checked in SQL). */
  periodKind: BudgetPeriodKind
  openingCarryMinor: number
  carryCapMinor: number | null
}

/** One (category, currency) expense total for the month, with the joined
 * category display snapshot (the SQL layer left-joins categories). */
export interface SpentRowLike {
  categoryId: string
  categoryName: string
  categoryColor: string
  categoryIcon: string
  currency: string
  total: number
}

/**
 * The month view: budgeted categories with spent/remaining/status (AC8.2)
 * plus the unbudgeted list (AC8.5 — expense categories with spend but no
 * ACTIVE budget for this month; a removed budget's category reappears
 * here). Spent is matched per (category, currency) — a budget only ever
 * sees spend in its own currency; nothing is ever summed across currencies
 * (ADR-0005). Both lists are sorted by spend (worst first), name, id, so
 * the page renders stably.
 */
export function buildBudgetMonth(
  month: string,
  budgetRows: BudgetRowLike[],
  spentRows: SpentRowLike[],
  // BUD-01 (task 4.3): the pure period fold's results, keyed
  // `${categoryId}|${currency}` like spentByKey. Optional — without it
  // every budget reads monthly (allowance = the row's amount, spent = the
  // month's total), exactly as before this feature existed. The read path
  // only ever passes entries for rollover/annual rows, so monthly rows
  // assemble byte-identically to the pre-BUD-01 output.
  periods?: ReadonlyMap<string, BudgetPeriodMonth>,
): BudgetMonth {
  const spentByKey = new Map(
    spentRows.map((row) => [`${row.categoryId}|${row.currency}`, row.total]),
  )
  // One derived row per budget: the wire DTO plus the VIEWED MONTH's spend
  // for coverage (AC8.5). An annual row's spentMinor is year to date and
  // must not inflate the month figure, so annual rows take their month
  // spend straight from the month aggregate; the other kinds already
  // report exactly the month as spent.
  const derived = budgetRows.map((row) => {
    const key = `${row.categoryId}|${row.currency}`
    const period = periods?.get(key)
    const monthSpent =
      period?.periodKind === 'annual'
        ? (spentByKey.get(key) ?? 0)
        : period
          ? period.spentMinor
          : (spentByKey.get(key) ?? 0)
    const budgetMinor = period?.budgetMinor ?? row.amountMinor
    const spent = period ? period.spentMinor : (spentByKey.get(key) ?? 0)
    const progress: BudgetProgress = {
      id: row.id,
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      categoryColor: row.categoryColor,
      categoryIcon: row.categoryIcon,
      currency: row.currency,
      budgetMinor,
      spentMinor: spent,
      remainingMinor: sumMinor(budgetMinor, -spent),
      status: budgetStatus(spent, budgetMinor),
      reason: budgetReason(
        spent,
        budgetMinor,
        row.currency,
        row.categoryIsFixed,
        period
          ? {
              periodKind: period.periodKind,
              carryInMinor: period.carryInMinor,
            }
          : undefined,
      ),
      categoryIsFixed: row.categoryIsFixed,
      effectiveFrom: row.effectiveFrom,
      // BUD-01 period fields: the fold's parts, or the monthly constants.
      periodKind: period?.periodKind ?? 'monthly',
      baseMinor: period?.baseMinor ?? row.amountMinor,
      carryInMinor: period?.carryInMinor ?? 0,
      carriesOutMinor: period?.carriesOutMinor ?? null,
      annualMonthsElapsed: period?.annualMonthsElapsed ?? null,
      monthlyFundingMinor: period?.monthlyFundingMinor ?? null,
      // The governing row's own knobs — the fold derives the carry, the ROW
      // stores the settings, and the edit dialog prefills from the wire.
      openingCarryMinor: row.openingCarryMinor,
      carryCapMinor: row.carryCapMinor,
    }
    return { progress, monthSpent }
  })
  const budgets = derived
    .map((d) => d.progress)
    .sort(
      (a, b) =>
        // Most-urgent first: over budgets, then at limit, then warnings,
        // then ok; within a state, the highest spend ratio (spent/budget)
        // leads.
        compareStatus(a.status, b.status) ||
        compareRatioDesc(a, b) ||
        a.categoryName.localeCompare(b.categoryName) ||
        (a.categoryId < b.categoryId
          ? -1
          : a.categoryId > b.categoryId
            ? 1
            : 0),
    )

  const budgetedCategories = new Set(budgetRows.map((row) => row.categoryId))
  const unbudgeted = spentRows
    .filter((row) => !budgetedCategories.has(row.categoryId))
    .map((row): UnbudgetedCategory => ({
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      categoryColor: row.categoryColor,
      categoryIcon: row.categoryIcon,
      currency: row.currency,
      spentMinor: row.total,
    }))
    .sort(
      (a, b) =>
        // Biggest unbudgeted spend first — the one-click set list leads
        // with the category the user most needs to budget.
        b.spentMinor - a.spentMinor ||
        a.categoryName.localeCompare(b.categoryName) ||
        (a.categoryId < b.categoryId
          ? -1
          : a.categoryId > b.categoryId
            ? 1
            : 0),
    )
  return {
    month,
    budgets,
    unbudgeted,
    coverage: buildCoverage(
      derived.map((d) => ({
        currency: d.progress.currency,
        spentMinor: d.monthSpent,
      })),
      unbudgeted,
    ),
  }
}

/**
 * Budget coverage per currency (AC8.5), summed from the budgeted rows'
 * VIEWED-MONTH spend and the unbudgeted list the page renders — so the
 * figure can never disagree with them. A currency appears when it has a
 * budget or unbudgeted spend. (BUD-01: the month figure, not the DTO's
 * `spentMinor`, so an annual budget's year-to-date spend never inflates
 * the coverage of the month being viewed.)
 *
 * Two ways a currency reports no share rather than a misleading one:
 * - `coveredPercent` is null unless both parts are non-negative and add up
 *   to positive spending (a net-refund month would give a ratio below zero
 *   or above one); the page then omits the line.
 * - The currency is left out entirely when a part cannot be summed as a
 *   safe integer. Unlike `sumMinor` this does not throw: coverage is an
 *   auxiliary figure, and a month too large to total must not fail the
 *   budgets page — every per-budget figure above is unaffected.
 */
function buildCoverage(
  budgetedSpends: Array<{ currency: string; spentMinor: number }>,
  unbudgeted: UnbudgetedCategory[],
): BudgetCoverage[] {
  // A null part means the running total has left the safe integer range.
  const parts = new Map<
    string,
    { budgeted: number | null; unbudgeted: number | null }
  >()
  const add = (
    currency: string,
    kind: 'budgeted' | 'unbudgeted',
    amount: number,
  ) => {
    const part = parts.get(currency) ?? { budgeted: 0, unbudgeted: 0 }
    part[kind] = part[kind] === null ? null : addMinor(part[kind], amount)
    parts.set(currency, part)
  }
  for (const spend of budgetedSpends)
    add(spend.currency, 'budgeted', spend.spentMinor)
  for (const row of unbudgeted) add(row.currency, 'unbudgeted', row.spentMinor)

  const coverage: BudgetCoverage[] = []
  for (const [currency, part] of [...parts.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const { budgeted, unbudgeted: unbudgetedMinor } = part
    if (budgeted === null || unbudgetedMinor === null) continue
    const shareable =
      budgeted >= 0 && unbudgetedMinor >= 0 && budgeted + unbudgetedMinor > 0
    coverage.push({
      currency,
      budgetedMinor: budgeted,
      unbudgetedMinor,
      // The division is a display ratio; it stays right even when the
      // (positive) total itself is past the safe integer range.
      coveredPercent: shareable
        ? budgeted / (budgeted + unbudgetedMinor)
        : null,
    })
  }
  return coverage
}

/** Adds two minor-unit totals, or null when the sum leaves the safe integer
 * range — the tolerant sum buildCoverage documents. */
function addMinor(total: number, amount: number): number | null {
  const sum = total + amount
  return Number.isSafeInteger(sum) ? sum : null
}

function compareStatus(
  a: BudgetProgress['status'],
  b: BudgetProgress['status'],
): number {
  const rank = { over: 0, at_limit: 1, warning: 2, ok: 3 } as const
  return rank[a] - rank[b]
}

function compareRatioDesc(a: BudgetProgress, b: BudgetProgress): number {
  // Cross-multiplied ratio compare (spent/budget), exact at every legal
  // magnitude: both operands are safe integers ≤ 9e15, so the products can
  // reach ~8e31 — far past 2^53 — and float math could flip ties at crore
  // scales. BigInt is used ONLY inside this comparator and never stored or
  // serialised: amounts themselves remain plain numbers (ADR-0005).
  const order =
    BigInt(a.spentMinor) * BigInt(b.budgetMinor) -
    BigInt(b.spentMinor) * BigInt(a.budgetMinor)
  return order === 0n ? 0 : order > 0n ? -1 : 1
}
