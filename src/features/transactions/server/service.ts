/**
 * Transactions service (Architecture §3): business rules, ownership and the
 * revision log. Framework-free (ADR-0013) — server/functions.ts is the only
 * caller. Every mutation and its revision row commit in ONE transaction
 * (ADR-0015); every `now` is injected so tests time-travel.
 *
 * Cross-feature reads go through the categories service (getCategory),
 * never its repo (Architecture §3).
 */
import { z } from 'zod'

import type { Scope } from '../../../db/owned'
import { isIsoDate, monthRange } from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR } from '../../../lib/money'
import { getCategory } from '../../categories/server/service'
import { clearTransactionLink } from '../../recurring/server/service'
import {
  createTransactionInput,
  listQuery,
  transactionIdInput,
  trashQuery,
  updateTransactionInput,
  type CategorySnapshot,
  type ListQuery,
  type RevisionAction,
  type RevisionValue,
  type TransactionDto,
  type TransactionIdInput,
} from '../schema'
import * as repo from './repo'
import type {
  NewTransaction,
  RevisionRow,
  TransactionRow,
  TransactionWithCategory,
} from './repo'
import { parseTransactionInput } from './validation'

/** entity_revisions discriminator for this feature. */
export const TRANSACTION_ENTITY = 'transaction'

/** Iteration 1 is single-currency (INR); multi-currency is a later phase. */
const DEFAULT_CURRENCY = 'INR'

/** Field-level revision payload: { [field]: { before, after } } (ADR-0015). */
type FieldDiff = Record<string, { before: RevisionValue; after: RevisionValue }>

const isoDatetime = z.iso.datetime()

function requireTransaction(
  row: TransactionWithCategory | undefined,
): TransactionWithCategory {
  if (!row) throw new AppError('NOT_FOUND', 'Transaction not found.')
  return row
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

function toDto(
  row: TransactionRow,
  category: TransactionWithCategory['category'],
  tagNames: string[],
): TransactionDto {
  return {
    id: row.id,
    kind: row.kind,
    amountMinor: row.amountMinor,
    currency: row.currency,
    date: row.date,
    categoryId: row.categoryId,
    category: category
      ? {
          id: category.id,
          name: category.name,
          color: category.color,
          icon: category.icon,
        }
      : null,
    tags: tagNames,
    notes: row.notes,
    isRecurring: row.recurringRuleId !== null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** Full DTO (category snapshot + tags) for a freshly loaded row. */
async function toDtoWithRelations(
  scope: Scope,
  row: TransactionWithCategory | undefined,
  tx?: repo.TransactionWrite,
): Promise<TransactionDto> {
  const loaded = requireTransaction(row)
  const tagMap = await repo.tagsForTransactions(
    scope,
    [loaded.transaction.id],
    tx,
  )
  return toDto(
    loaded.transaction,
    loaded.category,
    tagMap.get(loaded.transaction.id) ?? [],
  )
}

function toRevisionDto(row: RevisionRow): {
  id: string
  action: RevisionAction
  diff: FieldDiff
  createdAt: string
} {
  return {
    id: row.id,
    action: row.action,
    // The writer only ever stores RevisionValue-shaped diffs; the jsonb
    // column's wide type is narrowed here at the boundary.
    diff: row.diff as FieldDiff,
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * Normalises tag input: already trimmed by Zod; dedupe case-insensitively
 * keeping the FIRST spelling ('Food', 'food' → ['Food']).
 */
function normalizeTags(tags: string[]): string[] {
  const seen = new Map<string, string>()
  for (const tag of tags) {
    const key = tag.toLowerCase()
    if (!seen.has(key)) seen.set(key, tag)
  }
  return [...seen.values()]
}

function sameTagSet(a: string[], b: string[]): boolean {
  return (
    a.length === b.length &&
    a.every((tag) =>
      b.some((other) => other.toLowerCase() === tag.toLowerCase()),
    )
  )
}

/** The create revision records the full snapshot (before = null everywhere). */
function createDiff(row: TransactionRow, tags: string[]): FieldDiff {
  const snapshot: Record<string, RevisionValue> = {
    kind: row.kind,
    amountMinor: row.amountMinor,
    currency: row.currency,
    date: row.date,
    categoryId: row.categoryId,
    notes: row.notes,
    tags,
  }
  return Object.fromEntries(
    Object.entries(snapshot).map(([field, after]) => [
      field,
      { before: null, after },
    ]),
  )
}

function encodeCursor(value: string, id: string): string {
  return Buffer.from(`${value}~${id}`, 'utf8').toString('base64')
}

/**
 * The cursor is base64 of `${sortValue}~${id}`; `~` cannot occur in a date
 * or ISO timestamp, and ids are UUIDs. Corrupt or forged cursors are a
 * VALIDATION error, never a crash.
 */
function decodeCursor(
  cursor: string,
  expect: 'date' | 'timestamp',
): { value: string; id: string } {
  let decoded: string
  try {
    decoded = Buffer.from(cursor, 'base64').toString('utf8')
  } catch {
    throw invalidCursor(expect)
  }
  const separator = decoded.lastIndexOf('~')
  if (separator <= 0 || separator === decoded.length - 1) {
    throw invalidCursor(expect)
  }
  const value = decoded.slice(0, separator)
  const id = decoded.slice(separator + 1)
  const valueOk =
    expect === 'date' ? isIsoDate(value) : isoDatetime.safeParse(value).success
  if (!valueOk) throw invalidCursor(expect)
  return { value, id }
}

function invalidCursor(expect: 'date' | 'timestamp'): AppError {
  return new AppError(
    'VALIDATION',
    expect === 'date'
      ? 'The page cursor is not valid — reload the list.'
      : 'The Trash cursor is not valid — reload Trash.',
    { fieldErrors: { cursor: 'Invalid page cursor.' } },
  )
}

/**
 * The referenced category must be the user's own (foreign/missing → the
 * same NOT_FOUND, never a leak) and match the transaction kind (AC3.6).
 * Archived categories stay valid: archive only hides them from pickers.
 */
async function requireOwnedCategory(
  scope: Scope,
  categoryId: string,
  kind: TransactionRow['kind'],
): Promise<CategorySnapshot> {
  const category = await getCategory(scope, categoryId)
  if (!category) throw new AppError('NOT_FOUND', 'Category not found.')
  if (category.kind !== kind) {
    throw new AppError(
      'VALIDATION',
      `Choose a ${kind} category for a ${kind} transaction.`,
      {
        fieldErrors: {
          categoryId: `This is a ${category.kind} category — pick a ${kind} one.`,
        },
      },
    )
  }
  return {
    id: category.id,
    name: category.name,
    color: category.color,
    icon: category.icon,
  }
}

/** Creates a transaction (AC3.1) with its create revision. */
export async function createTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<TransactionDto> {
  const data = parseTransactionInput(createTransactionInput, input)
  assertAmount(data.amount)
  const category = await requireOwnedCategory(scope, data.categoryId, data.kind)
  const tags = normalizeTags(data.tags)

  return repo.inWriteTransaction(scope, async (tx) => {
    const values: NewTransaction = {
      id: crypto.randomUUID(),
      kind: data.kind,
      amountMinor: data.amount,
      currency: DEFAULT_CURRENCY,
      date: data.date,
      categoryId: data.categoryId,
      notes: data.notes ?? null,
      createdAt: now,
      updatedAt: now,
    }
    const row = await repo.insertTransaction(scope, values, tx)
    const tagRows =
      tags.length > 0 ? await repo.findOrCreateTagsByName(scope, tags, tx) : []
    const tagIds = tagRows.map((tag) => tag.id)
    await repo.setTransactionTags(scope, row.id, tagIds, tx)
    const tagNames = tagRows.map((tag) => tag.name)
    await repo.writeRevision(
      scope,
      {
        entityType: TRANSACTION_ENTITY,
        entityId: row.id,
        action: 'create',
        diff: createDiff(row, tagNames),
        createdAt: now,
      },
      tx,
    )
    return toDto(row, category, tagNames)
  })
}

/** Edits a transaction (AC3.3) with a field-level update revision. */
export async function updateTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<TransactionDto> {
  const data = parseTransactionInput(updateTransactionInput, input)
  if (data.amount !== undefined) assertAmount(data.amount)

  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockById(scope, data.id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found.')
    if (existing.deletedAt) {
      throw new AppError(
        'CONFLICT',
        'Restore the transaction from Trash before editing it.',
      )
    }

    if (
      data.categoryId !== undefined &&
      data.categoryId !== existing.categoryId
    ) {
      await requireOwnedCategory(scope, data.categoryId, existing.kind)
    }

    const changes: Partial<NewTransaction> = {}
    const diff: FieldDiff = {}
    if (data.amount !== undefined && data.amount !== existing.amountMinor) {
      changes.amountMinor = data.amount
      diff.amountMinor = { before: existing.amountMinor, after: data.amount }
    }
    if (data.date !== undefined && data.date !== existing.date) {
      changes.date = data.date
      diff.date = { before: existing.date, after: data.date }
    }
    if (
      data.categoryId !== undefined &&
      data.categoryId !== existing.categoryId
    ) {
      changes.categoryId = data.categoryId
      diff.categoryId = { before: existing.categoryId, after: data.categoryId }
    }
    if (data.notes !== undefined && data.notes !== existing.notes) {
      changes.notes = data.notes
      diff.notes = { before: existing.notes, after: data.notes }
    }

    // Tags replace the whole set when provided (omitted = keep as is).
    const currentTags = await repo.tagsForTransactions(scope, [data.id], tx)
    const beforeTags = currentTags.get(data.id) ?? []
    if (
      data.tags !== undefined &&
      !sameTagSet(normalizeTags(data.tags), beforeTags)
    ) {
      const tags = normalizeTags(data.tags)
      const tagRows =
        tags.length > 0
          ? await repo.findOrCreateTagsByName(scope, tags, tx)
          : []
      await repo.setTransactionTags(
        scope,
        data.id,
        tagRows.map((tag) => tag.id),
        tx,
      )
      diff.tags = { before: beforeTags, after: tags }
    }

    if (Object.keys(diff).length === 0) {
      // Nothing actually changed: no write, no revision (AC3.5 counts edits).
      return toDtoWithRelations(
        scope,
        await repo.findById(scope, data.id, tx),
        tx,
      )
    }

    const updated = await repo.updateById(
      scope,
      data.id,
      { ...changes, updatedAt: now },
      tx,
    )
    if (!updated) throw new AppError('NOT_FOUND', 'Transaction not found.')
    await repo.writeRevision(
      scope,
      {
        entityType: TRANSACTION_ENTITY,
        entityId: data.id,
        action: 'update',
        diff,
        createdAt: now,
      },
      tx,
    )
    // Fresh load so the DTO carries the joined category snapshot and tags.
    return toDtoWithRelations(
      scope,
      await repo.findById(scope, data.id, tx),
      tx,
    )
  })
}

/** Soft delete (AC3.4): the row moves to Trash and leaves every list. */
export async function softDeleteTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<TransactionDto> {
  const { id } = parseTransactionInput(transactionIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found.')
    if (existing.deletedAt) {
      throw new AppError('CONFLICT', 'This transaction is already in Trash.')
    }
    await repo.updateById(scope, id, { deletedAt: now, updatedAt: now }, tx)
    await repo.writeRevision(
      scope,
      {
        entityType: TRANSACTION_ENTITY,
        entityId: id,
        action: 'delete',
        diff: { deletedAt: { before: null, after: now.toISOString() } },
        createdAt: now,
      },
      tx,
    )
    return toDtoWithRelations(scope, await repo.findById(scope, id, tx), tx)
  })
}

/** Restores a soft-deleted transaction; history stays intact (AC3.4/AC3.5). */
export async function restoreTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<TransactionDto> {
  const { id } = parseTransactionInput(transactionIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found.')
    if (!existing.deletedAt) {
      throw new AppError('CONFLICT', 'This transaction is not in Trash.')
    }
    await repo.updateById(scope, id, { deletedAt: null, updatedAt: now }, tx)
    await repo.writeRevision(
      scope,
      {
        entityType: TRANSACTION_ENTITY,
        entityId: id,
        action: 'restore',
        diff: {
          deletedAt: { before: existing.deletedAt.toISOString(), after: null },
        },
        createdAt: now,
      },
      tx,
    )
    return toDtoWithRelations(scope, await repo.findById(scope, id, tx), tx)
  })
}

/**
 * Purge: hard delete of an already soft-deleted row (Trash "delete
 * forever"). Refused on live rows — the soft delete is the safety net.
 * No new revision row: revision_action has no purge action, and the existing
 * delete revision remains as the audit trail (revision rows are never
 * cascaded, so history outlives the purge).
 *
 * A GENERATED transaction purges too (ADR-0007): the ledger link is cleared
 * first, in the SAME transaction, so the RESTRICT foreign key cannot fail
 * (finding 1) — but the ledger ROW remains, so the occurrence is never
 * regenerated. Manual rows have no link to clear.
 */
export async function purgeTransaction(
  scope: Scope,
  input: unknown,
): Promise<TransactionIdInput> {
  const { id } = parseTransactionInput(transactionIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found.')
    if (!existing.deletedAt) {
      throw new AppError(
        'CONFLICT',
        'Move the transaction to Trash before deleting it permanently.',
      )
    }
    if (existing.recurringOccurrenceId !== null) {
      await clearTransactionLink(scope, id, tx)
    }
    if (!(await repo.deleteById(scope, id, tx))) {
      throw new AppError('NOT_FOUND', 'Transaction not found.')
    }
    return { id }
  })
}

/** The live list (AC3.2): newest first, cursor-paginated, filters applied. */
export async function listTransactions(
  scope: Scope,
  input: unknown,
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  const query = parseTransactionInput(listQuery, input)
  return readPage(
    scope,
    {
      cursor: query.cursor,
      pageSize: query.pageSize,
      month: query.month,
      kind: query.kind,
      categoryId: query.categoryId,
      tags: query.tags,
      q: query.q,
      recurring: query.recurring,
    },
    false,
  )
}

/** Trash page: only deleted rows, newest deletion first (AC3.4). */
export async function listTrash(
  scope: Scope,
  input: unknown,
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  const query = parseTransactionInput(trashQuery, input)
  return readPage(
    scope,
    { cursor: query.cursor, pageSize: query.pageSize },
    true,
  )
}

/** The filters both pages share; list-only fields stay optional. */
type PageQuery = Pick<
  ListQuery,
  | 'cursor'
  | 'pageSize'
  | 'month'
  | 'kind'
  | 'categoryId'
  | 'tags'
  | 'q'
  | 'recurring'
>

async function readPage(
  scope: Scope,
  query: PageQuery,
  onlyDeleted: boolean,
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  const filters: repo.ListFilters = {
    onlyDeleted,
    limit: query.pageSize + 1, // one extra row detects the next page
    month: query.month === undefined ? undefined : monthRangeOf(query.month),
    kind: query.kind,
    categoryId: query.categoryId,
    tags: query.tags,
    q: query.q === '' ? undefined : query.q,
    recurring: query.recurring,
    cursor:
      query.cursor === undefined
        ? undefined
        : decodeCursor(query.cursor, onlyDeleted ? 'timestamp' : 'date'),
  }

  const rows = await repo.listRows(scope, filters)
  const hasMore = rows.length > query.pageSize
  const pageRows = hasMore ? rows.slice(0, query.pageSize) : rows
  const tagMap = await repo.tagsForTransactions(
    scope,
    pageRows.map((row) => row.transaction.id),
  )
  const items = pageRows.map((row) =>
    toDto(row.transaction, row.category, tagMap.get(row.transaction.id) ?? []),
  )
  const last = pageRows.at(-1)?.transaction
  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor(
            onlyDeleted ? (last.deletedAt?.toISOString() ?? '') : last.date,
            last.id,
          )
        : null,
  }
}

/** Re-throws a bad month as the same VALIDATION shape the schema uses. */
function monthRangeOf(month: string): { start: string; endExclusive: string } {
  try {
    return monthRange(month)
  } catch {
    throw new AppError('VALIDATION', 'Use the YYYY-MM month format.', {
      fieldErrors: { month: 'Use the YYYY-MM month format.' },
    })
  }
}

/** History panel (AC3.5): newest first, for one owned transaction. */
export async function listRevisions(
  scope: Scope,
  input: unknown,
): Promise<
  Array<{
    id: string
    action: RevisionAction
    diff: FieldDiff
    createdAt: string
  }>
> {
  const { id } = parseTransactionInput(transactionIdInput, input)
  const rows = await repo.listRevisions(scope, TRANSACTION_ENTITY, id)
  return rows.map(toRevisionDto)
}
