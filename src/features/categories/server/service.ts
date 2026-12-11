/**
 * Categories service (Architecture §3): business rules, ownership and error
 * translation. Framework-free (ADR-0013) — the server functions and the auth
 * seed hook are the only callers.
 *
 * Uniqueness (AC2.2) is checked case-insensitively per (user, kind) here for
 * a friendly message, and again by the `categories_user_kind_lower_name_unique`
 * index, which also decides concurrent writes — a 23505 from the insert is
 * translated to the same CONFLICT error.
 */
import { z } from 'zod'

import type { Scope } from '../../../db/owned'
import { AppError } from '../../../lib/errors'
import { defaultCategories } from '../defaults'
import {
  createCategoryInput,
  type CategoryDto,
  type CreateCategoryInput,
  type ListQuery,
} from '../schema'
import * as repo from './repo'
import type { CategoryRow, DbExecutor, NewCategory } from './repo'

function toDto(row: CategoryRow): CategoryDto {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    icon: row.icon,
    color: row.color,
    isFixed: row.isFixed,
    isArchived: row.isArchived,
    isSeed: row.isSeed,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** Validated input only — a raw ZodError becomes a form-friendly AppError. */
function parseCreateInput(input: unknown): CreateCategoryInput {
  const result = createCategoryInput.safeParse(input)
  if (result.success) return result.data
  const { fieldErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError('VALIDATION', 'Please check the category details.', {
    fieldErrors: first,
  })
}

function duplicateMessage(kind: string, name: string): string {
  return `You already have a ${kind} category named “${name}”.`
}

/**
 * Drizzle wraps driver errors, so the PostgreSQL code sits on the error or
 * somewhere along its `cause` chain. 23505 = unique_violation.
 */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  while (current instanceof Error) {
    if ((current as { code?: string }).code === '23505') return true
    current = current.cause
  }
  return false
}

/** The user's categories; archived hidden unless includeArchived. */
export async function listCategories(
  scope: Scope,
  query: ListQuery,
): Promise<CategoryDto[]> {
  const rows = await repo.listByUser(scope, {
    kind: query.kind,
    includeArchived: query.includeArchived,
  })
  return rows.map(toDto)
}

/** Creates a category (id generated app-side, timestamps from `now`). */
export async function createCategory(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<CategoryDto> {
  const data = parseCreateInput(input)
  const color = data.color.toLowerCase()

  const existing = await repo.listByUser(scope, {
    kind: data.kind,
    includeArchived: true,
  })
  const duplicate = existing.some(
    (row) => row.name.toLowerCase() === data.name.toLowerCase(),
  )
  if (duplicate) {
    throw new AppError('CONFLICT', duplicateMessage(data.kind, data.name))
  }

  const values: NewCategory = {
    id: crypto.randomUUID(),
    name: data.name,
    kind: data.kind,
    icon: data.icon,
    color,
    isFixed: data.isFixed,
    isArchived: false,
    isSeed: false,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  }
  try {
    const row = await repo.insert(scope, values)
    return toDto(row)
  } catch (error) {
    // A concurrent create raced us past the pre-check; the index decides.
    if (isUniqueViolation(error)) {
      throw new AppError('CONFLICT', duplicateMessage(data.kind, data.name))
    }
    throw error
  }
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
  tx?: DbExecutor,
): Promise<void> {
  const scope: Scope = { userId }
  const rows: NewCategory[] = defaultCategories.map((seed) => ({
    id: crypto.randomUUID(),
    name: seed.name,
    kind: seed.kind,
    icon: seed.icon,
    color: seed.color,
    isFixed: seed.isFixed,
    isArchived: false,
    isSeed: true,
    sortOrder: seed.sortOrder,
  }))
  if (tx) {
    await repo.insertMany(scope, rows, tx, { onConflictDoNothing: true })
    return
  }
  await repo.inTransaction((trx) =>
    repo.insertMany(scope, rows, trx, { onConflictDoNothing: true }),
  )
}
