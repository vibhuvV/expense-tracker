/**
 * Budgets service (task 6.1, AC8.1–AC8.6, Architecture §3): business rules,
 * ownership and the revision log. Framework-free (ADR-0013) —
 * server/functions.ts is the only framework-facing caller and the insights
 * read model calls the typed `budgetProgressForMonth` seam.
 *
 * Invariants:
 * - A budget targets the user's own, EXPENSE, non-archived category —
 *   completing the AC2.4 budget-side guard (a budget can never reference an
 *   archived category).
 * - A change applies from the current month ON (AC8.3): `setBudget` refuses
 *   months before the user's current month and writes a row whose
 *   effective_from is that month's first day. Earlier months keep the row
 *   they had — listForMonth picks the greatest effective_from ≤ month start.
 * - Every create/update/remove writes an entity_revisions row ('budget')
 *   in the SAME transaction (ADR-0015).
 * - "Today" is derived from the user's time zone (ADR-0006); every `now` is
 *   injected so tests time-travel.
 */
import type { Scope } from '../../../db/owned'
import {
  DEFAULT_TIME_ZONE,
  monthRange,
  shiftMonth,
  todayIn,
} from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR } from '../../../lib/money'
import { getCategory } from '../../categories/server/service'
import type { CategoryDto } from '../../categories/schema'
import type { RevisionDto } from '../../transactions/schema'
import { buildBudgetMonth, type BudgetRowLike } from '../assemble'
import {
  foldBudgetPeriod,
  type BudgetPeriodMonth,
  type BudgetPeriodRow,
} from '../periods'
import {
  budgetIdInput,
  budgetMonthQuery,
  removeBudgetInput,
  setBudgetInput,
  type BudgetDto,
  type BudgetMonth,
  type BudgetProgress,
} from '../schema'
import * as repo from './repo'
import type { BudgetRow, EffectiveBudgetRow } from './repo'
import { parseBudgetInput } from './validation'

/** entity_revisions discriminator for this feature. */
export const BUDGET_ENTITY = 'budget'

/**
 * Phase 8 caps (task 8.5): a budget row's history and the Trash are
 * low-volume read models — capped newest-first reads, no cursor paging.
 * Documented for the unified Trash / history UI: nothing older than the
 * cap is reachable.
 */
export const REVISIONS_CAP = 200
export const TRASH_CAP = 200

/** Iteration 1 is single-currency (INR); multi-currency is a later phase. */
const DEFAULT_CURRENCY = 'INR'

/** Field-level revision payload: { [field]: { before, after } } (ADR-0015). */
type FieldDiff = Record<string, { before: unknown; after: unknown }>

function toDto(row: BudgetRow): BudgetDto {
  return {
    id: row.id,
    categoryId: row.categoryId,
    amountMinor: row.amountMinor,
    currency: row.currency,
    effectiveFrom: row.effectiveFrom,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * The referenced category must be the user's own (foreign/missing → the
 * same NOT_FOUND, never a leak), an EXPENSE category (A9: budgets are per
 * expense category) and NOT archived (AC2.4) — unless `check` is 'owned',
 * which only requires ownership (removal lifts the archived restriction:
 * clearing a leftover budget of an archived category is legitimate cleanup).
 */
async function requireCategory(
  scope: Scope,
  categoryId: string,
  check: 'expense' | 'owned',
): Promise<CategoryDto> {
  const category = await getCategory(scope, categoryId)
  if (!category) throw new AppError('NOT_FOUND', 'Category not found.')
  if (check === 'expense') {
    if (category.kind !== 'expense') {
      throw new AppError(
        'VALIDATION',
        'Choose an expense category for a budget.',
        {
          fieldErrors: {
            categoryId: `This is a ${category.kind} category — budgets are monthly expense limits.`,
          },
        },
      )
    }
    if (category.isArchived) {
      throw new AppError(
        'VALIDATION',
        'Choose a category that is not archived.',
        { fieldErrors: { categoryId: 'This category is archived.' } },
      )
    }
  }
  return category
}

/** Re-checks the amount invariant the database also enforces (check > 0). */
function assertAmount(amountMinor: number): void {
  if (
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0 ||
    amountMinor > MAX_AMOUNT_MINOR
  ) {
    throw new AppError('VALIDATION', 'Enter a valid amount.', {
      fieldErrors: { amount: 'Enter a valid amount.' },
    })
  }
}

/**
 * Sets (creates or changes) the budget of one category, effective from the
 * month's first day (AC8.1/AC8.3). A second change within the same month
 * UPDATES that month's row — one value per month; a re-set after a remove
 * restores the row (archived_at cleared). History: one revision per change.
 *
 * BUD-01 period rules (plan §Service rules):
 * - Omitted period fields are copied from the row that would otherwise
 *   govern the target month (the stored row for that exact month — including
 *   one being updated — else the latest earlier LIVE row); a brand-new
 *   category budget gets monthly defaults and never copies an opening carry.
 *   So an amount-only edit of a rollover budget stays rollover with its cap.
 * - An opening carry above zero is accepted only where it means something:
 *   a row that STARTS a run (rollover, and no live rollover row governs the
 *   month immediately before).
 * - A cap is accepted only on a rollover row; a switch that makes a row
 *   non-rollover zeroes/nulls its carry settings (the DB check would reject
 *   the write otherwise).
 * - D5: an explicit month always wins; the default month shifts to the NEXT
 *   month when the request switches the period kind — a mid-month switch has
 *   ambiguous carry.
 */
export async function setBudget(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<BudgetDto> {
  const data = parseBudgetInput(setBudgetInput, input)
  assertAmount(data.amount)
  const category = await requireCategory(scope, data.categoryId, 'expense')
  const settings = await repo.getBudgetSettings(scope)
  if (!settings) throw new AppError('NOT_FOUND', 'User not found.')
  if (settings.investmentReporting && category.isInvestment) {
    throw new AppError(
      'VALIDATION',
      'Choose a spending category for a budget.',
      {
        fieldErrors: {
          categoryId:
            'Investment contributions do not count towards spending limits.',
        },
      },
    )
  }
  const today = todayIn(settings.timeZone || DEFAULT_TIME_ZONE, now)
  const currentMonth = today.slice(0, 7)
  if (data.month !== undefined && data.month < currentMonth) {
    // AC8.3: a change applies from the current month on — history is read-only.
    throw new AppError(
      'VALIDATION',
      'Budgets can only be set for the current or a future month.',
      { fieldErrors: { month: 'Pick the current or a future month.' } },
    )
  }

  return repo.inWriteTransaction(scope, async (tx) => {
    // D5 (AC8.3): an explicit month always wins; the default stays the
    // current month unless the request switches the period kind relative to
    // the row governing the current month — that lands on the next month
    // (D6 refines an annual switch to the next JANUARY: a mid-year annual
    // start is a deliberate pick, never the silent default). Anchored on the
    // user's CURRENT month — API callers that omit the month mean "from now".
    let month = data.month ?? currentMonth
    if (data.month === undefined && data.periodKind !== undefined) {
      const governingNow = await repo.findGoverningRow(
        scope,
        data.categoryId,
        monthRange(currentMonth).start,
        tx,
      )
      if (governingNow?.periodKind !== data.periodKind) {
        month =
          data.periodKind === 'annual'
            ? `${Number(currentMonth.slice(0, 4)) + 1}-01`
            : shiftMonth(currentMonth, 1)
      }
    }
    const effectiveFrom = monthRange(month).start

    const existing = await repo.findByCategoryAndMonth(
      scope,
      data.categoryId,
      effectiveFrom,
      tx,
    )
    // The inheritance source (plan §Service rules): the stored row for the
    // exact target month — including one being updated/restored — else the
    // latest earlier LIVE row; undefined means monthly defaults.
    const governing =
      existing ??
      (await repo.findGoverningRow(scope, data.categoryId, effectiveFrom, tx))
    const periodKind = data.periodKind ?? governing?.periodKind ?? 'monthly'
    // A NEW row never copies an opening carry — only periodKind and the cap
    // are inherited; the stored month row keeps its own when omitted.
    let openingCarry =
      data.openingCarry ?? (existing ? existing.openingCarryMinor : 0)
    // The cap distinguishes OMITTED (inherit — the usual amount-only edit)
    // from an explicit null, which CLEARS it: the edit dialog prefills the
    // stored cap and sends null when the user empties the field.
    let carryCap =
      data.carryCap === undefined
        ? (governing?.carryCapMinor ?? null)
        : data.carryCap

    if (periodKind !== 'rollover') {
      // Explicit carry settings on a non-rollover row are refused...
      if (data.openingCarry !== undefined && data.openingCarry > 0) {
        throw new AppError(
          'VALIDATION',
          'Only carry-forward budgets can have an opening carry.',
          {
            fieldErrors: {
              openingCarry:
                'An opening carry applies to carry-forward budgets only.',
            },
          },
        )
      }
      if (data.carryCap !== undefined && data.carryCap !== null) {
        throw new AppError(
          'VALIDATION',
          'Only carry-forward budgets can have a carry cap.',
          {
            fieldErrors: {
              carryCap: 'A carry cap applies to carry-forward budgets only.',
            },
          },
        )
      }
      // ...and a SWITCH that makes the row non-rollover zeroes/nulls the
      // inherited carry settings (the DB check would reject the write).
      openingCarry = 0
      carryCap = null
    } else if (openingCarry > 0) {
      // An opening carry above zero starts a RUN: the month before the
      // target must not already be governed by a live rollover row.
      const previous = await repo.findGoverningRow(
        scope,
        data.categoryId,
        monthRange(shiftMonth(month, -1)).start,
        tx,
      )
      if (previous?.periodKind === 'rollover') {
        throw new AppError(
          'VALIDATION',
          'An opening carry belongs to the first month of a carry-forward run.',
          {
            fieldErrors: {
              openingCarry:
                'This month continues a carry-forward run — it already carries the unused allowance forward. Leave the opening carry empty.',
            },
          },
        )
      }
    }

    if (existing) {
      const restoring = existing.archivedAt !== null
      const unchanged =
        !restoring &&
        existing.amountMinor === data.amount &&
        existing.currency === DEFAULT_CURRENCY &&
        existing.periodKind === periodKind &&
        existing.openingCarryMinor === openingCarry &&
        (existing.carryCapMinor ?? null) === carryCap
      if (unchanged) return toDto(existing) // no write, no revision

      const diff: FieldDiff = {}
      if (existing.amountMinor !== data.amount) {
        diff.amountMinor = { before: existing.amountMinor, after: data.amount }
      }
      if (existing.periodKind !== periodKind) {
        diff.periodKind = { before: existing.periodKind, after: periodKind }
      }
      if (existing.openingCarryMinor !== openingCarry) {
        diff.openingCarryMinor = {
          before: existing.openingCarryMinor,
          after: openingCarry,
        }
      }
      if ((existing.carryCapMinor ?? null) !== carryCap) {
        diff.carryCapMinor = {
          before: existing.carryCapMinor ?? null,
          after: carryCap,
        }
      }
      if (restoring) {
        diff.archivedAt = {
          before: existing.archivedAt?.toISOString() ?? null,
          after: null,
        }
      }
      const updated = await repo.updateById(
        scope,
        existing.id,
        {
          amountMinor: data.amount,
          currency: DEFAULT_CURRENCY,
          periodKind,
          openingCarryMinor: openingCarry,
          carryCapMinor: carryCap,
          archivedAt: null,
          updatedAt: now,
        },
        tx,
      )
      if (!updated) throw new AppError('NOT_FOUND', 'Budget not found.')
      await repo.writeRevision(
        scope,
        {
          entityType: BUDGET_ENTITY,
          entityId: updated.id,
          action: restoring ? 'restore' : 'update',
          diff,
          createdAt: now,
        },
        tx,
      )
      return toDto(updated)
    }

    const row = await repo.insert(
      scope,
      {
        id: crypto.randomUUID(),
        categoryId: data.categoryId,
        amountMinor: data.amount,
        currency: DEFAULT_CURRENCY,
        periodKind,
        openingCarryMinor: openingCarry,
        carryCapMinor: carryCap,
        effectiveFrom,
        createdAt: now,
        updatedAt: now,
      },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: BUDGET_ENTITY,
        entityId: row.id,
        action: 'create',
        diff: {
          categoryId: { before: null, after: row.categoryId },
          amountMinor: { before: null, after: row.amountMinor },
          currency: { before: null, after: row.currency },
          effectiveFrom: { before: null, after: row.effectiveFrom },
          periodKind: { before: null, after: row.periodKind },
          openingCarryMinor: { before: null, after: row.openingCarryMinor },
          carryCapMinor: { before: null, after: row.carryCapMinor ?? null },
        },
        createdAt: now,
      },
      tx,
    )
    return toDto(row)
  })
}

/**
 * Removes (soft-archives) the whole budget of one category (AC8.1): every
 * live row is archived in one transaction, one delete revision each. The
 * category must be owned; removal is idempotent (nothing live → removed 0).
 */
export async function removeBudget(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<{ categoryId: string; removed: number }> {
  const { categoryId } = parseBudgetInput(removeBudgetInput, input)
  await requireCategory(scope, categoryId, 'owned')
  return repo.inWriteTransaction(scope, async (tx) => {
    const rows = await repo.archiveAllByCategory(scope, categoryId, now, tx)
    for (const row of rows) {
      await repo.writeRevision(
        scope,
        {
          entityType: BUDGET_ENTITY,
          entityId: row.id,
          action: 'delete',
          diff: {
            archivedAt: { before: null, after: now.toISOString() },
          },
          createdAt: now,
        },
        tx,
      )
    }
    return { categoryId, removed: rows.length }
  })
}

function toRevisionDto(row: repo.RevisionRow): RevisionDto {
  return {
    id: row.id,
    action: row.action,
    // The writer only ever stores RevisionValue-shaped diffs; the jsonb
    // column's wide type is narrowed here at the boundary (transactions
    // precedent).
    diff: row.diff as RevisionDto['diff'],
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * One budget row's edit history (AC14.2): newest first, capped at
 * REVISIONS_CAP. Foreign ids return an empty list — never a leak (ADR-0004).
 */
export async function listBudgetRevisions(
  scope: Scope,
  input: unknown,
): Promise<RevisionDto[]> {
  const { id } = parseBudgetInput(budgetIdInput, input)
  const rows = await repo.listBudgetRevisions(
    scope,
    BUDGET_ENTITY,
    id,
    REVISIONS_CAP,
  )
  return rows.map(toRevisionDto)
}

/**
 * Trash restore (AC14.1) for budgets. Inventory note: the existing restore
 * path IS the setBudget re-set — but it needs a categoryId AND amount as
 * input, which the unified Trash does not carry, so the Trash needs a
 * by-row-id restore. This keeps the row's own amount and effective_from
 * (the row resumes governing exactly the months it governed — no history
 * rewrite, AC8.3) and clears archived_at, the exact change setBudget's
 * restore branch writes. The category must still be an owned, expense,
 * non-archived one — a restored budget on an archived category would be
 * invisible in the month view (AC8.6), so it is refused like setBudget
 * refuses it; Trash flags such rows canRestore=false.
 */
export async function restoreBudget(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<BudgetDto> {
  const { id } = parseBudgetInput(budgetIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockBudgetById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Budget not found.')
    if (!existing.archivedAt) {
      throw new AppError('CONFLICT', 'This budget is not in Trash.')
    }
    await requireCategory(scope, existing.categoryId, 'expense')

    const updated = await repo.updateById(
      scope,
      existing.id,
      { archivedAt: null, updatedAt: now },
      tx,
    )
    if (!updated) throw new AppError('NOT_FOUND', 'Budget not found.')
    await repo.writeRevision(
      scope,
      {
        entityType: BUDGET_ENTITY,
        entityId: existing.id,
        action: 'restore',
        diff: {
          archivedAt: {
            before: existing.archivedAt.toISOString(),
            after: null,
          },
        },
        createdAt: now,
      },
      tx,
    )
    return toDto(updated)
  })
}

/**
 * Trash purge (AC14.1): hard-deletes an already archived budget row.
 * Budgets have no child tables (the category FK is on THIS row), so the
 * only guard is the soft-delete safety net. No new revision row, exactly
 * like the transactions purge: the delete revision remains as the audit
 * trail and outlives the purge (ADR-0015).
 */
export async function purgeBudget(
  scope: Scope,
  input: unknown,
): Promise<{ id: string }> {
  const { id } = parseBudgetInput(budgetIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockBudgetById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Budget not found.')
    if (!existing.archivedAt) {
      throw new AppError(
        'CONFLICT',
        'Move the budget to Trash before deleting it permanently.',
      )
    }
    if (!(await repo.deleteBudgetById(scope, id, tx))) {
      throw new AppError('NOT_FOUND', 'Budget not found.')
    }
    return { id }
  })
}

/** One unified-Trash entry (AC14.1) — the shape the Trash page merges. */
export interface BudgetTrashItem {
  entityType: typeof BUDGET_ENTITY
  entityId: string
  label: string
  /** ISO 8601 instant of the removal (the Trash list sorts on it). */
  deletedAt: string
  canRestore: boolean
  canPurge: boolean
}

/**
 * The budgets' Trash list (AC14.1): archived rows, newest removal first,
 * capped at TRASH_CAP. canRestore is false while the category itself is
 * archived (the restore would be refused); canPurge is always true.
 */
export async function listBudgetTrash(
  scope: Scope,
): Promise<BudgetTrashItem[]> {
  const rows = await repo.listArchivedWithCategory(scope, TRASH_CAP)
  return rows.map((row) => ({
    entityType: BUDGET_ENTITY,
    entityId: row.id,
    label: row.categoryName,
    deletedAt: row.archivedAt?.toISOString() ?? '',
    canRestore: !row.categoryIsArchived,
    canPurge: true,
  }))
}

/**
 * The month view (AC8.2/AC8.5/AC8.6): budgeted categories with spent,
 * remaining, status and its reason, the unbudgeted list (expense categories
 * with spend but no active budget) and the coverage figure. Spent comes
 * from the transactions aggregate: soft-deleted excluded, recurring-
 * generated included, per currency.
 */
export async function listForMonth(
  scope: Scope,
  input: unknown,
): Promise<BudgetMonth> {
  const { month } = parseBudgetInput(budgetMonthQuery, input)
  return buildMonthView(scope, month)
}

/** The typed read seam for other features (Architecture §3 — insights calls
 * THIS, never the repo): the month's budgeted categories with status. */
export async function budgetProgressForMonth(
  scope: Scope,
  month: string,
): Promise<BudgetProgress[]> {
  return (await buildMonthView(scope, month)).budgets
}

/** Loads the effective budgets + the month's spend aggregate and assembles
 * the pure view (both callers share the exact same two statements). BUD-01:
 * only when an effective row is rollover or annual does the read path add
 * the history and spend-by-month statements and fold the period fields —
 * a user with only monthly budgets runs exactly the two original queries. */
async function buildMonthView(
  scope: Scope,
  month: string,
): Promise<BudgetMonth> {
  const range = monthRange(month)
  const [budgetRows, spentRows] = await Promise.all([
    repo.listEffectiveForMonth(scope, range.start),
    repo.listSpentByCategory(scope, range),
  ])
  const rowLikes: BudgetRowLike[] = budgetRows.map(
    (row: EffectiveBudgetRow) => ({
      id: row.id,
      categoryId: row.categoryId,
      currency: row.currency,
      amountMinor: row.amountMinor,
      effectiveFrom: row.effectiveFrom,
      categoryName: row.categoryName,
      categoryColor: row.categoryColor,
      categoryIcon: row.categoryIcon,
      categoryIsFixed: row.categoryIsFixed,
      periodKind: row.periodKind,
      openingCarryMinor: row.openingCarryMinor,
      carryCapMinor: row.carryCapMinor,
    }),
  )
  const periodRows = budgetRows.filter((row) => row.periodKind !== 'monthly')
  const periods =
    periodRows.length === 0
      ? undefined
      : await foldMonthPeriods(scope, periodRows, range)
  return buildBudgetMonth(month, rowLikes, spentRows, periods)
}

/**
 * The period fold's inputs for every rollover/annual effective row (plan
 * §Read path): the categories' row history up to the viewed month and the
 * signed spend grouped by month from the earliest needed month (a rollover
 * category's earliest run start; 1 January of the viewed year for annual
 * ones, D6) through the month's end, folded per (category, currency). The
 * fold's throws are deliberately NOT caught — a malformed history must fail
 * loudly, never miscompute (plan §Risks).
 */
async function foldMonthPeriods(
  scope: Scope,
  periodRows: EffectiveBudgetRow[],
  viewedRange: { start: string; endExclusive: string },
): Promise<Map<string, BudgetPeriodMonth>> {
  const categoryIds = [...new Set(periodRows.map((row) => row.categoryId))]
  const history = await repo.listHistoryForCategories(
    scope,
    categoryIds,
    viewedRange.start,
  )

  // Rows and spend are folded per (category, currency) — never mixed
  // (ADR-0005); the fold itself refuses rows of any other currency.
  const historyByPair = new Map<string, BudgetPeriodRow[]>()
  for (const row of history) {
    const key = `${row.categoryId}|${row.currency}`
    const rows = historyByPair.get(key) ?? []
    rows.push({
      effectiveFrom: row.effectiveFrom,
      currency: row.currency,
      amountMinor: row.amountMinor,
      periodKind: row.periodKind,
      openingCarryMinor: row.openingCarryMinor,
      carryCapMinor: row.carryCapMinor,
      // listHistoryForCategories returns live rows only; the fold drops
      // archived candidates itself, so this is always false here.
      archived: false,
    })
    historyByPair.set(key, rows)
  }

  // The earliest month whose spend any of these folds READS: months before
  // a run's first month govern at zero (no spend read); an annual fold reads
  // from 1 January of the viewed month's year (D6). Extra earlier months in
  // the series would be harmless, but the run start keeps the aggregate small.
  let earliestStart: string | null = null
  for (const row of periodRows) {
    const start =
      row.periodKind === 'annual'
        ? `${viewedRange.start.slice(0, 4)}-01-01`
        : (firstRunStart(
            historyByPair.get(`${row.categoryId}|${row.currency}`) ?? [],
          ) ?? row.effectiveFrom)
    if (earliestStart === null || start < earliestStart) earliestStart = start
  }
  const spendRows = await repo.listSpentByCategoryMonth(scope, {
    start: earliestStart ?? viewedRange.start,
    endExclusive: viewedRange.endExclusive,
  })
  const spendByPair = new Map<
    string,
    Array<{ month: string; spentMinor: number }>
  >()
  for (const row of spendRows) {
    const key = `${row.categoryId}|${row.currency}`
    const rows = spendByPair.get(key) ?? []
    rows.push({ month: row.month, spentMinor: row.total })
    spendByPair.set(key, rows)
  }

  const periods = new Map<string, BudgetPeriodMonth>()
  for (const row of periodRows) {
    const key = `${row.categoryId}|${row.currency}`
    const folded = foldBudgetPeriod({
      viewedMonth: viewedRange.start,
      currency: row.currency,
      rows: historyByPair.get(key) ?? [],
      spend: spendByPair.get(key) ?? [],
    })
    // A live row governs the viewed month (listEffectiveForMonth found it),
    // so the fold cannot return null here; skip defensively regardless.
    if (folded) periods.set(key, folded)
  }
  return periods
}

/** The first month of the category's first rollover run in its live
 * history: rows arrive month by month and the latest earlier live row
 * governs until a new one takes over, so a run starts exactly when a
 * rollover row follows a row of another period (or nothing). */
function firstRunStart(rows: BudgetPeriodRow[]): string | undefined {
  const sorted = [...rows].sort((a, b) =>
    a.effectiveFrom < b.effectiveFrom
      ? -1
      : a.effectiveFrom > b.effectiveFrom
        ? 1
        : 0,
  )
  let governing: BudgetPeriodRow | undefined
  for (const row of sorted) {
    if (row.periodKind === 'rollover' && governing?.periodKind !== 'rollover') {
      return row.effectiveFrom
    }
    governing = row
  }
  return undefined
}
