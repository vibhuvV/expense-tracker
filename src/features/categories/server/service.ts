/**
 * Categories service (Architecture §3): business rules, ownership and error
 * translation. Framework-free (ADR-0013) — the server functions and the auth
 * seed hook are the only callers.
 *
 * PostgreSQL decides name equivalence (AC2.2) so the service and database
 * never disagree about how to fold case.
 */
import type { Scope } from '../../../db/owned'
import { AppError } from '../../../lib/errors'
import { defaultCategories } from '../defaults'
import { countRulesForCategory } from '../../recurring/server/service'
import {
  categoryIdInput,
  createCategoryInput,
  listQuery,
  reassignAndDeleteInput,
  reorderCategoriesInput,
  updateCategoryInput,
  type CategoryDto,
  type CategoryIdInput,
  type CategoryKind,
  type ReassignResult,
} from '../schema'
import * as repo from './repo'
import type { CategoryRow, CategoryTransaction, NewCategory } from './repo'
import { parseCategoryInput } from './validation'

function toDto(row: CategoryRow): CategoryDto {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    icon: row.icon,
    color: row.color,
    isFixed: row.isFixed,
    isInvestment: row.isInvestment,
    isArchived: row.isArchived,
    isSeed: row.isSeed,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * Drizzle wraps driver errors, so the PostgreSQL code sits on the error or
 * somewhere along its `cause` chain. Match the name index specifically.
 */
function isNameConflict(error: unknown): boolean {
  let current: unknown = error
  while (current instanceof Error) {
    const { code, constraint } = current as {
      code?: string
      constraint?: string
    }
    if (
      code === '23505' &&
      constraint === 'categories_user_kind_lower_name_unique'
    ) {
      return true
    }
    current = current.cause
  }
  return false
}

async function withUniqueName<TResult>(
  kind: CategoryKind,
  name: string,
  write: () => Promise<TResult>,
): Promise<TResult> {
  try {
    return await write()
  } catch (error) {
    if (!isNameConflict(error)) throw error
    const message = `You already have an ${kind} category named “${name}”.`
    throw new AppError('CONFLICT', message, { fieldErrors: { name: message } })
  }
}

function requireCategory(row: CategoryRow | undefined): CategoryRow {
  if (!row) throw new AppError('NOT_FOUND', 'Category not found.')
  return row
}

/**
 * Read one owned category, or null when missing/foreign — the cross-feature
 * read path for other services (transactions, Architecture §3). The
 * transactions service translates null into its own NOT_FOUND.
 */
export async function getCategory(
  scope: Scope,
  id: string,
): Promise<CategoryDto | null> {
  const row = await repo.findById(scope, id)
  return row ? toDto(row) : null
}

/** The user's categories; archived hidden unless includeArchived. */
export async function listCategories(
  scope: Scope,
  input: unknown,
  tx?: CategoryTransaction,
): Promise<CategoryDto[]> {
  const query = parseCategoryInput(listQuery, input)
  const rows = await repo.listByUser(scope, query, tx)
  return rows.map(toDto)
}

/** Creates a category (id generated app-side, timestamps from `now`). */
export async function createCategory(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<CategoryDto> {
  const data = parseCategoryInput(createCategoryInput, input)
  if (data.isInvestment && data.kind !== 'expense') {
    throw new AppError(
      'VALIDATION',
      'Only expense categories can track investments.',
    )
  }
  const values: NewCategory = {
    id: crypto.randomUUID(),
    name: data.name,
    kind: data.kind,
    icon: data.icon,
    color: data.color,
    isFixed: data.isFixed,
    isInvestment: data.isInvestment,
    isArchived: false,
    isSeed: false,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  }
  return withUniqueName(data.kind, data.name, () =>
    repo.inWriteTransaction(scope, async (tx) => {
      const row = await repo.insert(scope, values, tx)
      return toDto(row)
    }),
  )
}

export async function updateCategory(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<CategoryDto> {
  const { id, name, icon, color, isFixed, isInvestment } = parseCategoryInput(
    updateCategoryInput,
    input,
  )
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = requireCategory(await repo.lockById(scope, id, tx))
    if (isInvestment && existing.kind !== 'expense') {
      throw new AppError(
        'VALIDATION',
        'Only expense categories can track investments.',
      )
    }
    const row = await withUniqueName(existing.kind, name ?? existing.name, () =>
      repo.updateById(
        scope,
        id,
        {
          name,
          icon,
          color,
          isFixed,
          isInvestment,
          updatedAt: now,
        },
        tx,
      ),
    )
    return toDto(requireCategory(row))
  })
}

async function setArchived(
  scope: Scope,
  input: unknown,
  isArchived: boolean,
  now: Date,
): Promise<CategoryDto> {
  const { id } = parseCategoryInput(categoryIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const row = requireCategory(await repo.lockById(scope, id, tx))
    if (row.isArchived === isArchived) return toDto(row)
    if (isArchived) {
      // AC2.4: archiving is blocked while an ACTIVE recurring rule still
      // generates from this category (cancelled/trashed rules may keep the
      // reference) — counts come from the recurring service (Architecture
      // §3), inside this same transaction. Budgets arrive in Phase 6.
      const references = await repo.countReferences(scope, id, tx)
      const recurring = await countRulesForCategory(scope, id, tx)
      if (recurring.active > 0 || references.activeBudgets > 0) {
        throw new AppError(
          'CONFLICT',
          `This category is used by ${recurring.active} active recurring rule(s) and ${references.activeBudgets} active budget(s). Update them before archiving.`,
        )
      }
    }
    const updated = await repo.updateById(
      scope,
      id,
      { isArchived, updatedAt: now },
      tx,
    )
    return toDto(requireCategory(updated))
  })
}

export function archiveCategory(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<CategoryDto> {
  return setArchived(scope, input, true, now)
}

export function unarchiveCategory(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<CategoryDto> {
  return setArchived(scope, input, false, now)
}

export async function deleteCategory(
  scope: Scope,
  input: unknown,
): Promise<CategoryIdInput> {
  const { id } = parseCategoryInput(categoryIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    // A parent row lock also blocks concurrent FK checks when dependent
    // tables land, so the reference guard and delete share one transaction.
    requireCategory(await repo.lockById(scope, id, tx))
    // AC2.4/AC2.5: every reference blocks the delete — transactions and
    // budgets here, ALL recurring rules through the recurring service
    // (the composite FK is ON DELETE RESTRICT, so even a cancelled or
    // trashed rule row physically blocks the delete; counting everything
    // gives the friendly conflict with its counts first).
    const references = await repo.countReferences(scope, id, tx)
    const recurring = await countRulesForCategory(scope, id, tx)
    if (
      references.transactions > 0 ||
      recurring.total > 0 ||
      references.budgets > 0
    ) {
      throw new AppError(
        'CONFLICT',
        `This category is used by ${references.transactions} transaction(s) (including trash), ${recurring.total} recurring rule(s), and ${references.budgets} budget(s). Move those transactions or remove those references before deleting.`,
      )
    }
    if (!(await repo.deleteById(scope, id, tx))) {
      throw new AppError('NOT_FOUND', 'Category not found.')
    }
    return { id }
  })
}

/**
 * AC2.5 end to end: move every transaction (trash included) from `from` to
 * `to`, then delete `from` — ONE transaction, so a move without a delete or
 * the reverse can never happen. The target must be owned (404 otherwise),
 * of the SAME KIND as the source (a kind-consistent ledger), and visible
 * (not archived — moved rows would vanish from every picker-driven flow).
 */
export async function reassignAndDelete(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<ReassignResult> {
  const { from, to } = parseCategoryInput(reassignAndDeleteInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const source = requireCategory(await repo.lockById(scope, from, tx))
    const target = requireCategory(await repo.lockById(scope, to, tx))
    if (source.kind !== target.kind) {
      throw new AppError(
        'VALIDATION',
        `Choose another ${source.kind} category to move these transactions to.`,
        {
          fieldErrors: {
            to: `This is a ${target.kind} category — pick a ${source.kind} one.`,
          },
        },
      )
    }
    if (target.isArchived) {
      throw new AppError(
        'VALIDATION',
        'Choose a category that is not archived.',
        { fieldErrors: { to: 'This category is archived.' } },
      )
    }
    const moved = await repo.reassignTransactions(
      scope,
      source.id,
      target.id,
      now,
      tx,
    )
    if (!(await repo.deleteById(scope, source.id, tx))) {
      throw new AppError('NOT_FOUND', 'Category not found.')
    }
    return { moved, fromId: source.id, toId: target.id }
  })
}

export async function reorderCategories(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<CategoryDto[]> {
  const { kind, ids, expectedIds } = parseCategoryInput(
    reorderCategoriesInput,
    input,
  )
  return repo.inWriteTransaction(scope, async (tx) => {
    const filters = { kind, includeArchived: true }
    const rows = await repo.listByUser(scope, filters, tx)
    const existing = new Map(rows.map((row) => [row.id, row]))
    for (const id of ids) requireCategory(existing.get(id))
    if (
      ids.length !== rows.length ||
      expectedIds.length !== rows.length ||
      rows.some((row, index) => row.id !== expectedIds[index])
    ) {
      throw new AppError(
        'CONFLICT',
        'The category list has changed. Refresh it and try again.',
      )
    }
    if (ids.length === 0) return []
    await repo.persistOrder(scope, kind, ids, now, tx)
    return (await repo.listByUser(scope, filters, tx)).map(toDto)
  })
}

/**
 * Seeds the 18 default categories for a new account (AC1.9) in ONE
 * transaction, idempotent (`on conflict do nothing`) so a retried hook can
 * never fail sign-up. Called from databaseHooks.user.create.after — keep the
 * import in src/server/auth.ts pointed at this function only.
 *
 * Rows are built INSIDE the call (fresh UUIDs per sign-up): module-level rows
 * would carry fixed ids, and `on conflict do nothing` would then silently
 * seed zero rows for every account after the first per process (the failing
 * test that proved it lives in categories.server.test.ts).
 */
export async function seedUserDefaults(
  userId: string,
  tx?: CategoryTransaction,
): Promise<void> {
  const scope: Scope = { userId }
  const rows: NewCategory[] = defaultCategories.map((seed) => ({
    id: crypto.randomUUID(),
    name: seed.name,
    kind: seed.kind,
    icon: seed.icon,
    color: seed.color,
    isFixed: seed.isFixed,
    isInvestment: seed.isInvestment,
    isArchived: false,
    isSeed: true,
    sortOrder: seed.sortOrder,
  }))
  await repo.inWriteTransaction(
    scope,
    (trx) => repo.insertMany(scope, rows, trx, { onConflictDoNothing: true }),
    tx,
  )
}
