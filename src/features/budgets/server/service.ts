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
import { DEFAULT_TIME_ZONE, monthRange, todayIn } from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR } from '../../../lib/money'
import { getCategory } from '../../categories/server/service'
import type { CategoryDto } from '../../categories/schema'
import type { RevisionDto } from '../../transactions/schema'
import { buildBudgetMonth, type BudgetRowLike } from '../assemble'
import {
  budgetMonthQuery,
  removeBudgetInput,
  setBudgetInput,
  type BudgetDto,
  type BudgetMonth,
  type BudgetProgress,
} from '../schema'
import * as repo from './repo'
import type { BudgetRow, EffectiveBudgetRow } from './repo'
import { budgetIdInput, parseBudgetInput } from './validation'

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
  const month = data.month ?? currentMonth
  if (month < currentMonth) {
    // AC8.3: a change applies from the current month on — history is read-only.
    throw new AppError(
      'VALIDATION',
      'Budgets can only be set for the current or a future month.',
      { fieldErrors: { month: 'Pick the current or a future month.' } },
    )
  }
  const effectiveFrom = monthRange(month).start

  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.findByCategoryAndMonth(
      scope,
      data.categoryId,
      effectiveFrom,
      tx,
    )
    if (existing) {
      const restoring = existing.archivedAt !== null
      const unchanged =
        !restoring &&
        existing.amountMinor === data.amount &&
        existing.currency === DEFAULT_CURRENCY
      if (unchanged) return toDto(existing) // no write, no revision

      const diff: FieldDiff = {}
      if (existing.amountMinor !== data.amount) {
        diff.amountMinor = { before: existing.amountMinor, after: data.amount }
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
 * the pure view (both callers share the exact same two statements). */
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
    }),
  )
  return buildBudgetMonth(month, rowLikes, spentRows)
}
