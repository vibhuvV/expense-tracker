/**
 * Transactions service (Architecture §3): business rules, ownership and the
 * revision log. Framework-free (ADR-0013) — server/functions.ts is the only
 * caller. Every mutation and its revision row commit in ONE transaction
 * (ADR-0015); every `now` is injected so tests time-travel.
 *
 * Cross-feature reads go through the categories service (getCategory) and
 * the payment-cards service (requireActiveCard), never a foreign repo.
 *
 * Payment invariants (ADR-0018) are judged by the shared `paymentIssues`
 * rule. The Zod contract runs it for inline field messages; this layer runs
 * it AGAIN on every create and edit, because the service — not the form —
 * is the boundary that MCP and any future caller go through.
 */
import { z } from 'zod'

import type { Scope } from '../../../db/owned'
import { csvDocument } from '../../../lib/csv'
import { addDays, isIsoDate, monthRange } from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { formatMinorAsDecimal, MAX_AMOUNT_MINOR } from '../../../lib/money'
import { getCategory } from '../../categories/server/service'
import { requireActiveCard } from '../../payment-cards/server/service'
import { clearTransactionLink } from '../../recurring/server/service'
import { paymentIssues } from '../payment-rules'
import {
  createPaymentTransactionInput,
  listQuery,
  spendingSummary,
  transactionIdInput,
  trashQuery,
  updateTransactionInput,
  type ParsedListFilters,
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

/**
 * The stored payment method as readers present it. A legacy expense with no
 * stored method is `null` — "unknown" — until the user assigns one. Income
 * is always Cash & Bank (ADR-0018; the database check reads a NULL there as
 * cash_bank), so it is presented as such rather than as unknown.
 */
function paymentMethodOf(row: TransactionRow) {
  return row.paymentMethod ?? (row.kind === 'income' ? 'cash_bank' : null)
}

function reportingClassification({
  transaction,
  isContribution,
}: TransactionWithCategory) {
  if (transaction.kind !== 'expense') return transaction.kind
  return isContribution ? 'investment' : 'spending'
}

function toDto(
  loaded: TransactionWithCategory,
  tagNames: string[],
): TransactionDto {
  const { transaction: row, category, cardName } = loaded
  return {
    id: row.id,
    reportingClassification: reportingClassification(loaded),
    kind: row.kind,
    amountMinor: row.amountMinor,
    currency: row.currency,
    date: row.date,
    categoryId: row.categoryId,
    paymentMethod: paymentMethodOf(row),
    cardId: row.cardId,
    cardName,
    isRefund: row.isRefund,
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

/** Full DTO (category snapshot, tags and card name) for a freshly loaded row. */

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
  return toDto(loaded, tagMap.get(loaded.transaction.id) ?? [])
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
    paymentMethod: row.paymentMethod,
    cardId: row.cardId,
    isRefund: row.isRefund,
    isInvestment: row.isInvestment,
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
) {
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
  return category
}

/**
 * The values the shared write core needs: integer paise, a resolved
 * category id (null for a repayment) and the payment facts. Parsing and tag
 * normalisation happen in the CALLER (the browser path and the MCP path
 * validate differently); ownership, the payment matrix and the write itself
 * are shared, so no caller can bypass them.
 */
export interface CreateTransactionValues {
  kind: TransactionRow['kind']
  amountMinor: number
  currency: string
  date: string
  categoryId: string | null
  /** Absent means Cash & Bank — new rows are never left with an unknown method. */
  paymentMethod?: 'cash_bank' | 'card'
  cardId?: string | null
  isRefund?: boolean
  notes: string | null
  tags: string[]
}

/** Turns the payment matrix's findings into one VALIDATION error with field messages. */
function invalidPayment(issues: ReturnType<typeof paymentIssues>): AppError {
  const [first] = issues
  return new AppError(
    'VALIDATION',
    first?.message ?? 'Choose a valid payment method.',
    {
      fieldErrors: Object.fromEntries(
        issues.map(({ field, message }) => [field, message]),
      ),
    },
  )
}

/**
 * The shared transaction write core (plan step 3): insert the row, link its
 * tags and write the create revision — ALL inside the caller's transaction
 * (`tx`), so the browser path (createTransaction's own inWriteTransaction)
 * and the MCP path (claim + write + store in ONE transaction) can never
 * drift.
 *
 * Re-checks every ADR-0018 invariant here, whatever the caller validated:
 * the amount is positive paise, the payment combination is one of the
 * matrix's rows, an income/expense has an OWNED category of the matching
 * kind while a repayment has none, and a card that is used is the caller's
 * own, ACTIVE and of the same currency — checked through requireActiveCard
 * INSIDE this transaction, so the row lock it takes keeps archival from
 * racing the write. Returns the DTO from a fresh load of the inserted row.
 */
export async function createTransactionCore(
  scope: Scope,
  values: CreateTransactionValues,
  now: Date,
  tx: repo.TransactionWrite,
): Promise<TransactionDto> {
  assertAmount(values.amountMinor)
  const paymentMethod = values.paymentMethod ?? 'cash_bank'
  const cardId = values.cardId ?? null
  const issues = paymentIssues({
    kind: values.kind,
    categoryId: values.categoryId,
    paymentMethod,
    cardId,
    isRefund: values.isRefund,
  })
  if (issues.length > 0) throw invalidPayment(issues)
  // An income or expense needs an OWNED category of the matching kind; a
  // repayment must not have one. A missing or foreign id is the same
  // NOT_FOUND, never a leak.
  const category =
    values.categoryId === null
      ? null
      : await requireOwnedCategory(scope, values.categoryId, values.kind)
  if (cardId) await requireActiveCard(scope, cardId, values.currency, tx)

  const row = await repo.insertTransaction(
    scope,
    {
      id: crypto.randomUUID(),
      kind: values.kind,
      amountMinor: values.amountMinor,
      currency: values.currency,
      date: values.date,
      categoryId: values.categoryId,
      paymentMethod,
      cardId,
      isRefund: values.isRefund ?? false,
      isInvestment: category?.isInvestment ?? false,
      notes: values.notes,
      createdAt: now,
      updatedAt: now,
    },
    tx,
  )
  const tagRows =
    values.tags.length > 0
      ? await repo.findOrCreateTagsByName(scope, values.tags, tx)
      : []
  await repo.setTransactionTags(
    scope,
    row.id,
    tagRows.map((tag) => tag.id),
    tx,
  )
  await repo.writeRevision(
    scope,
    {
      entityType: TRANSACTION_ENTITY,
      entityId: row.id,
      action: 'create',
      diff: createDiff(
        row,
        tagRows.map((tag) => tag.name),
      ),
      createdAt: now,
    },
    tx,
  )
  // Fresh load so the DTO carries the joined category snapshot, the tags
  // and the card's name — the same shape every later read returns.
  return toDtoWithRelations(scope, await repo.findById(scope, row.id, tx), tx)
}

/** Creates a transaction (AC3.1) with its create revision. */
export async function createTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<TransactionDto> {
  const data = parseTransactionInput(createPaymentTransactionInput, input)
  return repo.inWriteTransaction(scope, (tx) =>
    createTransactionCore(
      scope,
      {
        kind: data.kind,
        amountMinor: data.amount,
        currency: DEFAULT_CURRENCY,
        date: data.date,
        categoryId: data.categoryId ?? null,
        paymentMethod: data.paymentMethod,
        cardId: data.cardId,
        isRefund: data.isRefund,
        notes: data.notes ?? null,
        tags: normalizeTags(data.tags),
      },
      now,
      tx,
    ),
  )
}

/**
 * The payment state an edit resolves to: an omitted field keeps its STORED
 * value, so an unrelated edit of a legacy row leaves its method unknown
 * (never converted by the side of a notes or tag change).
 */
interface PaymentState {
  paymentMethod: TransactionRow['paymentMethod']
  cardId: string | null
  isRefund: boolean
}

/**
 * Archived cards (ADR-0018): only a change that can move debt needs an
 * active card — the amount, the date, the payment method, the card or the
 * refund flag. A card named on EITHER side of a card change is affected.
 * Notes-, tags- and category-only edits of a historical row stay possible.
 */
function movesDebt(
  existing: TransactionRow,
  data: { amount?: number; date?: string },
  payment: PaymentState,
): boolean {
  return (
    (data.amount !== undefined && data.amount !== existing.amountMinor) ||
    (data.date !== undefined && data.date !== existing.date) ||
    payment.paymentMethod !== existing.paymentMethod ||
    payment.cardId !== existing.cardId ||
    payment.isRefund !== existing.isRefund
  )
}

/**
 * Edits a transaction (AC3.3) with a field-level update revision. Kind is
 * immutable (the schema has no kind field), so the payment matrix is judged
 * for the STORED kind against the state the patch resolves to.
 */
export async function updateTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
  options?: {
    tx: repo.TransactionWrite
    expectedUpdatedAt: string
    kind: 'expense'
  },
): Promise<TransactionDto> {
  const data = parseTransactionInput(updateTransactionInput, input)
  if (data.amount !== undefined) assertAmount(data.amount)

  async function update(tx: repo.TransactionWrite) {
    const existing = await repo.lockById(scope, data.id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found.')
    if (existing.deletedAt) {
      throw new AppError(
        'CONFLICT',
        'Restore the transaction from Trash before editing it.',
      )
    }

    if (
      options &&
      existing.updatedAt.toISOString() !== options.expectedUpdatedAt
    ) {
      throw new AppError(
        'CONFLICT',
        'The transaction changed. Read it again before editing.',
      )
    }
    if (options && existing.kind !== options.kind) {
      throw new AppError(
        'VALIDATION',
        'Choose an expense to update its payment method.',
      )
    }

    const payment: PaymentState = {
      paymentMethod: data.paymentMethod ?? existing.paymentMethod,
      cardId: data.cardId === undefined ? existing.cardId : data.cardId,
      isRefund: data.isRefund ?? existing.isRefund,
    }
    const categoryId = data.categoryId ?? existing.categoryId
    const issues = paymentIssues({
      kind: existing.kind,
      categoryId,
      ...payment,
    })
    if (issues.length > 0) throw invalidPayment(issues)
    // Snapshot a new category only on explicit reassignment. Edits to a
    // category's defaults must never rewrite previously reviewed history.
    let isInvestment = existing.isInvestment
    if (
      data.categoryId !== undefined &&
      data.categoryId !== existing.categoryId
    ) {
      isInvestment = (
        await requireOwnedCategory(scope, data.categoryId, existing.kind)
      ).isInvestment
    }
    // The check runs INSIDE the write transaction: requireActiveCard takes a
    // shared lock on the card until commit, so archiving cannot race it.
    if (movesDebt(existing, data, payment)) {
      for (const cardId of new Set([existing.cardId, payment.cardId])) {
        if (cardId)
          await requireActiveCard(scope, cardId, existing.currency, tx)
      }
    }

    const changes: Partial<NewTransaction> = {}
    const diff: FieldDiff = {}
    /** Records one changed column: the write and its revision stay in step. */
    const track = <TField extends keyof NewTransaction & string>(
      field: TField,
      before: RevisionValue,
      after: NewTransaction[TField],
    ): void => {
      changes[field] = after
      diff[field] = { before, after: after as RevisionValue }
    }

    if (payment.paymentMethod !== existing.paymentMethod) {
      track('paymentMethod', existing.paymentMethod, payment.paymentMethod)
    }
    if (payment.cardId !== existing.cardId) {
      track('cardId', existing.cardId, payment.cardId)
    }
    if (payment.isRefund !== existing.isRefund) {
      track('isRefund', existing.isRefund, payment.isRefund)
    }
    if (data.amount !== undefined && data.amount !== existing.amountMinor) {
      track('amountMinor', existing.amountMinor, data.amount)
    }
    if (data.date !== undefined && data.date !== existing.date) {
      track('date', existing.date, data.date)
    }
    if (categoryId !== existing.categoryId) {
      track('categoryId', existing.categoryId, categoryId)
      if (isInvestment !== existing.isInvestment) {
        track('isInvestment', existing.isInvestment, isInvestment)
      }
    }
    if (data.notes !== undefined && data.notes !== existing.notes) {
      track('notes', existing.notes, data.notes)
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

    const updatedAt = new Date(
      Math.max(now.getTime(), existing.updatedAt.getTime() + 1),
    )
    const updated = await repo.updateById(
      scope,
      data.id,
      { ...changes, updatedAt },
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
        createdAt: updatedAt,
      },
      tx,
    )
    // Fresh load so the DTO carries the joined category snapshot, the tags
    // and the card's name.
    return toDtoWithRelations(
      scope,
      await repo.findById(scope, data.id, tx),
      tx,
    )
  }
  return repo.inWriteTransaction(scope, update, options?.tx)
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
    // Deleting moves debt off the card, so the card must be active (ADR-0018).
    if (existing.cardId) {
      await requireActiveCard(scope, existing.cardId, existing.currency, tx)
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
    // Restoring moves debt back onto the card, so the card must be active.
    if (existing.cardId) {
      await requireActiveCard(scope, existing.cardId, existing.currency, tx)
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

/**
 * Empty Trash (AC14.1): permanently purges EVERY soft-deleted transaction in
 * the scope, in ONE write transaction (the per-user advisory lock makes the
 * read → clear → delete sequence race-free against this user's other
 * writes). Each row reuses exactly the per-row purge semantics of
 * purgeTransaction: generated rows clear their ledger link first so the
 * RESTRICT key cannot fail — the ledger ROW remains, so the occurrence is
 * never regenerated (ADR-0007) — tag links cascade away with the row and
 * revision rows outlive the purge. No new revision rows (same as purge);
 * the existing delete revisions stay as the audit trail. Live rows are
 * never touched (the soft delete is the safety net), an empty trash is a
 * success with count 0, and nothing is refused — the confirmation lives in
 * the UI (AC14.1 allows emptying the whole trash).
 */
export async function emptyTrash(scope: Scope): Promise<{ count: number }> {
  return repo.inWriteTransaction(scope, async (tx) => {
    const doomed = await repo.listDeletedForPurge(scope, tx)
    // Same guard as the per-row purge: only generated rows carry a ledger
    // link, and only its clearing keeps the RESTRICT foreign key satisfied.
    for (const row of doomed) {
      if (row.recurringOccurrenceId !== null) {
        await clearTransactionLink(scope, row.id, tx)
      }
    }
    const purged = await repo.deleteAllDeleted(scope, tx)
    // The delete's own RETURNING list is the count of truth, not the read.
    return { count: purged.length }
  })
}

/**
 * The live list (AC3.2): newest first, cursor-paginated, filters applied.
 * The wire shape is `listQuery` (see ParsedListFilters in schema.ts).
 */
export async function listTransactions(
  scope: Scope,
  input: unknown,
  searchOptions?: { searchCardNames: boolean },
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  return readPage(scope, parseListFilters(input), false, searchOptions)
}

/**
 * Shared validate+parse for the list-filter wire contract — THE reuse point
 * for task 8.2: the CSV export route runs the URL's raw filters through
 * THIS function so the export matches the list page exactly (same paise
 * parse, same month-vs-range rule, same inclusive bounds), then reads rows
 * with the same repo filters.
 */
export function parseListFilters(input: unknown): ParsedListFilters {
  return parseTransactionInput(listQuery, input)
}

/**
 * Trash page: only deleted rows, newest deletion first (AC3.4), behind the
 * SAME filters as the live list — the wire shape is `listQuery` too.
 */
export async function listTrash(
  scope: Scope,
  input: unknown,
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  return readPage(scope, parseTransactionInput(trashQuery, input), true)
}

/** Every field of the parsed list filters (the whole contract, post-parse). */
type PageQuery = ParsedListFilters

/**
 * The one list→repo filter mapping for every surface that reads rows with
 * the list semantics (task 8.2): the paginated list, Trash and the CSV
 * export.
 * The singular deep-link `categoryId` folds into the same IN-list as a
 * union — alone it means exactly what it always meant; with both present
 * the filter widens rather than silently intersecting. An empty `q` means
 * "no search". Pagination-only fields (limit, cursor) and the trash switch
 * stay with the callers, which spread this over them.
 */
function listFiltersOf(query: PageQuery): repo.ExportFilters {
  const categoryIds = [
    ...(query.categoryIds ?? []),
    ...(query.categoryId === undefined ? [] : [query.categoryId]),
  ]
  return {
    month: query.month === undefined ? undefined : monthRangeOf(query.month),
    dateFrom: query.from,
    dateTo: query.to,
    kind: query.kind,
    reportingClassification: query.reportingClassification,
    paymentMethod: query.paymentMethod,
    cardId: query.cardId,
    categoryIds: categoryIds.length > 0 ? categoryIds : undefined,
    tags: query.tags,
    q: query.q === '' ? undefined : query.q,
    recurring: query.recurring,
    amountMinMinor: query.amountMin,
    amountMaxMinor: query.amountMax,
  }
}

async function readPage(
  scope: Scope,
  query: PageQuery,
  onlyDeleted: boolean,
  searchOptions?: { searchCardNames: boolean },
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  const filters: repo.ListFilters = {
    onlyDeleted,
    limit: query.pageSize + 1, // one extra row detects the next page
    ...listFiltersOf(query),
    ...searchOptions,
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
    toDto(row, tagMap.get(row.transaction.id) ?? []),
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

/**
 * The CSV export (task 8.2, AC13.1–AC13.4). The wire filters are the LIST
 * endpoint's, parsed ONCE through parseListFilters (minus cursor/pageSize,
 * which belong to pagination and never reach this function), applied to one
 * unpaginated live read. Column order is the PRD's (AC13.2); amounts go out
 * as exact plain decimals from paise (AC13.4); the RFC 4180 writer in
 * lib/csv owns quoting, CRLF, the BOM and formula neutralisation (AC13.3).
 * The route adds transport only (session, headers) — everything that
 * decides WHAT is exported lives here.
 */
export interface TransactionsCsvExport {
  /** UTF-8 text (BOM included), CRLF rows, ready as the response body. */
  csv: string
  /** ASCII-safe Content-Disposition filename derived from the time filter. */
  filename: string
}

/**
 * Header row exactly as the PRD names the columns (AC13.2), followed by the
 * ADR-0018 payment columns: `Payment method` (cash_bank, card or unknown —
 * a legacy expense not yet assigned), `Card` (the card's name) and `Refund`
 * (yes/no). A repayment therefore reads at once as money that left Cash &
 * Bank for the named card, and never as spending.
 */
const EXPORT_HEADER: string[] = [
  'Date',
  'Type',
  'Category',
  'Amount',
  'Currency',
  'Tags',
  'Notes',
  'Recurring rule',
  'Payment method',
  'Card',
  'Refund',
  'Reporting classification',
]

export async function exportTransactionsCsv(
  scope: Scope,
  input: unknown,
): Promise<TransactionsCsvExport> {
  const query = parseListFilters(input)
  const rows = await repo.exportRows(scope, listFiltersOf(query))
  const tagMap = await repo.tagsForTransactions(
    scope,
    rows.map((row) => row.transaction.id),
  )
  const lines = rows.map((row) => [
    // The date column is the stored ISO day itself — never locale-formatted.
    row.transaction.date,
    row.transaction.kind,
    row.category?.name ?? '',
    // Exact plain decimal from integer paise — no symbol, no grouping.
    formatMinorAsDecimal(row.transaction.amountMinor),
    row.transaction.currency,
    // Comma-space joined; quoting/escaping is the writer's job.
    (tagMap.get(row.transaction.id) ?? []).join(', '),
    row.transaction.notes ?? '',
    row.ruleTitle ?? '',
    paymentMethodOf(row.transaction) ?? 'unknown',
    // A repayment names its destination card; purchases name the card paid.
    row.cardName ?? '',
    row.transaction.isRefund ? 'yes' : 'no',
    reportingClassification(row),
  ])
  return {
    csv: csvDocument([EXPORT_HEADER, ...lines]),
    filename: exportFilename(query.month, query.from, query.to),
  }
}

/**
 * The download name mirrors the time filter so repeated exports sort in the
 * browser: `transactions-2026-12.csv`, `transactions-2026-12-01_to_2026-12-31.csv`
 * (one-sided ranges keep the missing side out: `transactions-from-…` /
 * `transactions-until-…`), otherwise `transactions-all.csv`. Every
 * component is an ISO string — ASCII-safe inside the quoted header value.
 */
function exportFilename(
  month: string | undefined,
  from: string | undefined,
  to: string | undefined,
): string {
  if (month !== undefined) return `transactions-${month}.csv`
  if (from !== undefined && to !== undefined) {
    return `transactions-${from}_to_${to}.csv`
  }
  if (from !== undefined) return `transactions-from-${from}.csv`
  if (to !== undefined) return `transactions-until-${to}.csv`
  return 'transactions-all.csv'
}

export async function getSpendingSummary(scope: Scope, today: string) {
  const totals = await repo.spendingTotals(
    scope,
    addDays(today, -6),
    today,
    DEFAULT_CURRENCY,
  )
  const result = spendingSummary.safeParse({
    ...totals,
    currency: DEFAULT_CURRENCY,
  })
  if (!result.success)
    throw new AppError(
      'VALIDATION',
      'Spending totals are too large to display.',
    )
  return result.data
}
