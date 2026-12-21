/**
 * Recurring service — business rules for recurring_rules (task 4.4,
 * Architecture §6, ADR-0007/0015) plus the purge seam for the transactions
 * feature. Framework-free (ADR-0013) — server/functions.ts is the only
 * framework-facing caller; other features call the exported read/count
 * seams, never this repo (Architecture §3).
 *
 * Every mutation and its revision row commit in ONE transaction (ADR-0015)
 * under a per-user advisory lock; every `now` is injected so tests
 * time-travel. "Today" for mutations comes from the user's time_zone
 * (loaded like the materialiser does); read services receive `today` as a
 * parameter from the server functions, which compute it in the user's zone.
 *
 * Key invariants (AC5.5–AC5.10, Architecture §6):
 * - create never backfills: generate_from_date = max(start_date, today).
 * - a schedule edit (frequency/start_date) also moves generate_from_date
 *   forward to max(generate_from_date, today) — edits never backfill.
 * - resume restarts generation from today — the pause never backfills.
 * - cancel is terminal: any further edit, resume or delete is a 409.
 * - a rule with ledger occurrences cannot be deleted, only cancelled.
 */
import { requireActiveCard } from '../../payment-cards/server/service'
import { getCategory } from '../../categories/server/service'
import type { RecurringFrequency } from '../contracts'
import { nextOccurrence, occurrencesBetween } from '../engine/schedule'
import type { RevisionDto } from '../../transactions/schema'
import {
  createRuleInput,
  draftFromTransactionInput,
  ruleFilters,
  ruleIdInput,
  updateRuleInput,
  type RecurringRuleDto,
  type RecurringRulePage,
  type RevisionValue,
  type RuleDraft,
  type RuleIdInput,
} from '../schema'
import { RECURRING_RULE_ENTITY } from '../../../db/schema/revisions'
import type { Scope } from '../../../db/owned'
import {
  DEFAULT_TIME_ZONE,
  addDays,
  addMonths,
  todayIn,
} from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR, sumMinor } from '../../../lib/money'
import * as txnRepo from '../../transactions/server/repo'
import * as repo from './repo'
import type {
  NewRecurringRule,
  RecurringRuleRow,
  RecurringRuleWithCategory,
  TransactionWrite,
} from './repo'
import { parseRecurringInput } from './validation'

/**
 * Clears a generated transaction's ledger link (ADR-0007): the transactions
 * service's purge path calls this inside its own write transaction so a
 * generated transaction can be hard-deleted without hitting the RESTRICT
 * foreign key. The ledger row REMAINS — history stays interpretable and the
 * occurrence is never regenerated.
 */
export async function clearTransactionLink(
  scope: Scope,
  transactionId: string,
  tx: TransactionWrite,
): Promise<void> {
  await repo.clearTransactionLink(scope, transactionId, tx)
}

/**
 * The rules list is capped rather than cursor-paginated: a personal-finance
 * user's rule count is small and stable (the plan's "capped list with a
 * total" option). The page carries the unfiltered total so the UI can say
 * "showing N of M".
 */
const RULES_LIST_CAP = 200

/** AC5.8's yearly cost window: [today, today + 1 year). */
const YEARLY_COST_MONTHS = 12

/**
 * Phase 8 caps (task 8.5): rules, their history and the Trash are
 * low-volume read models — capped newest-first reads, no cursor paging
 * (same rationale as RULES_LIST_CAP). Documented for the unified Trash /
 * history UI: nothing older than the cap is reachable.
 */
export const REVISIONS_CAP = 200
export const TRASH_CAP = 200

/** Field-level revision payload: { [field]: { before, after } } (ADR-0015). */
type FieldDiff = Record<string, { before: RevisionValue; after: RevisionValue }>

/** Re-checks the amount invariant the database also enforces (check > 0). */
function assertRuleAmount(amountMinor: number): void {
  if (
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0 ||
    amountMinor > MAX_AMOUNT_MINOR
  ) {
    throw new AppError('VALIDATION', 'Enter a valid amount.', {
      fieldErrors: { amountMinor: 'Enter a valid amount.' },
    })
  }
}

/**
 * "Today" in the rule owner's time zone, for the mutations that write day
 * columns (generate_from_date, paused_on, cancelled_on). Same lookup the
 * materialiser uses; a missing user row is a 404, never a silent default.
 */
async function todayFor(scope: Scope, now: Date): Promise<string> {
  const runState = await repo.getUserRunState(scope)
  if (!runState) throw new AppError('NOT_FOUND', 'User not found.')
  return todayIn(runState.timeZone || DEFAULT_TIME_ZONE, now)
}

/**
 * The referenced category must be the user's own (foreign/missing → the
 * same NOT_FOUND, never a leak), of the SAME kind as the rule, and NOT
 * archived (a rule keeps generating, so archived categories are invalid
 * here — unlike one-off transactions, where archive only hides pickers).
 */
async function requireRuleCategory(
  scope: Scope,
  categoryId: string,
  kind: RecurringRuleRow['kind'],
): Promise<void> {
  const category = await getCategory(scope, categoryId)
  if (!category) throw new AppError('NOT_FOUND', 'Category not found.')
  if (category.kind !== kind) {
    throw new AppError(
      'VALIDATION',
      `Choose a ${kind} category for a ${kind} rule.`,
      {
        fieldErrors: {
          categoryId: `This is a ${category.kind} category — pick a ${kind} one.`,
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

/** Next due date from `today`, honouring the inclusive end date. */
function ruleNextDueDate(
  rule: Pick<
    RecurringRuleRow,
    'status' | 'frequency' | 'startDate' | 'endDate'
  >,
  today: string,
): string | null {
  if (rule.status !== 'active') return null
  const next = nextOccurrence(
    { frequency: rule.frequency, startDate: rule.startDate },
    today,
  )
  if (next === null) return null
  if (rule.endDate !== null && next > rule.endDate) return null
  return next
}

/**
 * AC5.8 yearly cost: amountMinor × the occurrences of [today, today+1yr),
 * computed by the engine so clamped month-end rules count exactly once per
 * short month. Integer-only accumulation via sumMinor: near the amount cap
 * a plain `count * amount` multiply could silently leave the safe range.
 */
function ruleYearlyCost(
  frequency: RecurringFrequency,
  startDate: string,
  amountMinor: number,
  today: string,
): number {
  // [today, anniversary) as an inclusive engine range: the day before the
  // anniversary. addMonths' clamp (29 Feb → 28 Feb) matches the engine's.
  const until = addDays(addMonths(today, YEARLY_COST_MONTHS), -1)
  const dates = occurrencesBetween({ frequency, startDate }, today, until)
  return dates.reduce((total) => sumMinor(total, amountMinor), 0)
}

function toDto(
  row: RecurringRuleWithCategory,
  occurrenceCount: number,
  today: string,
): RecurringRuleDto {
  const rule = row.rule
  return {
    id: rule.id,
    isInvestment: row.isInvestment,
    kind: rule.kind,
    title: rule.title,
    notes: rule.notes,
    amountMinor: rule.amountMinor,
    currency: rule.currency,
    categoryId: rule.categoryId,
    cardId: rule.cardId,
    // RESTRICTed while referenced, so present in practice; the empty string
    // keeps the DTO shape total for the defensive null case.
    categoryName: row.category?.name ?? '',
    frequency: rule.frequency,
    startDate: rule.startDate,
    endDate: rule.endDate,
    status: rule.status,
    pausedOn: rule.pausedOn,
    cancelledOn: rule.cancelledOn,
    nextDueDate: ruleNextDueDate(rule, today),
    yearlyCostMinor: ruleYearlyCost(
      rule.frequency,
      rule.startDate,
      rule.amountMinor,
      today,
    ),
    occurrenceCount,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  }
}

/** Loads the count map once and builds the DTO for one rule row. */
async function toDtoWithCount(
  scope: Scope,
  row: RecurringRuleWithCategory,
  today: string,
  tx?: repo.TransactionWrite,
): Promise<RecurringRuleDto> {
  const occurrenceCount = await repo.countOccurrencesByRule(
    scope,
    row.rule.id,
    tx,
  )
  return toDto(row, occurrenceCount, today)
}

function requireRule(
  row: RecurringRuleWithCategory | undefined,
): RecurringRuleWithCategory {
  if (!row) throw new AppError('NOT_FOUND', 'Recurring rule not found.')
  return row
}

/** Guards shared by every mutation: 404 when missing, 409 when trashed. */
async function lockLiveRule(
  scope: Scope,
  id: string,
  tx: TransactionWrite,
): Promise<RecurringRuleRow> {
  const existing = await repo.lockRuleById(scope, id, tx)
  if (!existing) throw new AppError('NOT_FOUND', 'Recurring rule not found.')
  if (existing.deletedAt) {
    throw new AppError(
      'CONFLICT',
      'Restore the rule from Trash before changing it.',
    )
  }
  return existing
}

/** Cancel is terminal (AC5.5): no edit, resume or delete afterwards. */
function assertNotCancelled(rule: RecurringRuleRow): void {
  if (rule.status === 'cancelled') {
    throw new AppError(
      'CONFLICT',
      'This rule is cancelled — cancelled rules are final.',
    )
  }
}

/** The create revision records the full snapshot (before = null everywhere). */
function createRuleDiff(row: RecurringRuleRow): FieldDiff {
  const snapshot: Record<string, RevisionValue> = {
    kind: row.kind,
    title: row.title,
    notes: row.notes,
    amountMinor: row.amountMinor,
    currency: row.currency,
    categoryId: row.categoryId,
    cardId: row.cardId,
    paymentMethod: row.paymentMethod,
    frequency: row.frequency,
    startDate: row.startDate,
    endDate: row.endDate,
    generateFromDate: row.generateFromDate,
    status: row.status,
  }
  return Object.fromEntries(
    Object.entries(snapshot).map(([field, after]) => [
      field,
      { before: null, after },
    ]),
  )
}

async function validateRuleCard(
  scope: Scope,
  kind: RecurringRuleRow['kind'],
  cardId: string,
  currency: string,
  tx: TransactionWrite,
) {
  if (kind !== 'expense') {
    throw new AppError(
      'VALIDATION',
      'Only recurring expenses can use a card.',
      {
        fieldErrors: { cardId: 'Choose Cash & Bank for income.' },
      },
    )
  }
  await requireActiveCard(scope, cardId, currency, tx)
}

/** Creates a rule (AC5.1/AC5.7): no backfill, category re-checked here. */
export async function createRule(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<RecurringRuleDto> {
  const data = parseRecurringInput(createRuleInput, input)
  assertRuleAmount(data.amountMinor)
  const today = await todayFor(scope, now)
  await requireRuleCategory(scope, data.categoryId, data.kind)

  const startDate = data.startDate ?? today
  // AC5.7: never backfill before the creation day.
  const generateFromDate = startDate > today ? startDate : today

  return repo.inWriteTransaction(scope, async (tx) => {
    if (data.cardId)
      await validateRuleCard(scope, data.kind, data.cardId, data.currency, tx)
    const values: NewRecurringRule = {
      id: crypto.randomUUID(),
      kind: data.kind,
      title: data.title,
      notes: data.notes ?? null,
      amountMinor: data.amountMinor,
      currency: data.currency,
      categoryId: data.categoryId,
      cardId: data.cardId ?? null,
      paymentMethod: data.cardId ? 'card' : 'cash_bank',
      frequency: data.frequency,
      startDate,
      endDate: data.endDate ?? null,
      generateFromDate,
      status: 'active',
      pausedOn: null,
      cancelledOn: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    }
    const row = await repo.insertRule(scope, values, tx)
    await repo.writeRevision(
      scope,
      {
        entityType: RECURRING_RULE_ENTITY,
        entityId: row.id,
        action: 'create',
        diff: createRuleDiff(row),
        createdAt: now,
      },
      tx,
    )
    // AC5.2/ADR-0008: a rule starting today must post on the user's NEXT
    // request, so the freshness hook may not short-circuit on this
    // morning's stamp — clear it (NULL = not run) inside this transaction.
    await repo.clearRunStamp(scope, tx)
    return toDtoWithCount(
      scope,
      requireRule(await repo.findRuleWithCategoryById(scope, row.id, tx)),
      today,
      tx,
    )
  })
}

/**
 * Edits a rule (AC5.6). Amount/category/title/notes/currency/end-date edits
 * affect future occurrences only (generated transactions are snapshots). A
 * schedule edit (frequency or startDate) ALSO moves generate_from_date to
 * max(generate_from_date, today) so it never backfills (Architecture §6).
 */
export async function updateRule(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<RecurringRuleDto> {
  const data = parseRecurringInput(updateRuleInput, input)
  if (data.amountMinor !== undefined) assertRuleAmount(data.amountMinor)
  const today = await todayFor(scope, now)

  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await lockLiveRule(scope, data.id, tx)
    assertNotCancelled(existing)

    if (
      data.categoryId !== undefined &&
      data.categoryId !== existing.categoryId
    ) {
      await requireRuleCategory(scope, data.categoryId, existing.kind)
    }

    const changes: Partial<NewRecurringRule> = {}
    const diff: FieldDiff = {}
    const track = <TField extends keyof NewRecurringRule & string>(
      field: TField,
      after: NewRecurringRule[TField],
      before: RevisionValue,
    ): void => {
      changes[field] = after
      diff[field] = { before, after: after as RevisionValue }
    }

    if (data.title !== undefined && data.title !== existing.title) {
      track('title', data.title, existing.title)
    }
    if (data.notes !== undefined && data.notes !== existing.notes) {
      track('notes', data.notes, existing.notes)
    }
    if (
      data.amountMinor !== undefined &&
      data.amountMinor !== existing.amountMinor
    ) {
      track('amountMinor', data.amountMinor, existing.amountMinor)
    }
    if (data.currency !== undefined && data.currency !== existing.currency) {
      track('currency', data.currency, existing.currency)
    }
    const cardId = data.cardId === undefined ? existing.cardId : data.cardId
    if (
      cardId &&
      (cardId !== existing.cardId || changes.currency !== undefined)
    ) {
      await validateRuleCard(
        scope,
        existing.kind,
        cardId,
        data.currency ?? existing.currency,
        tx,
      )
    }
    if (cardId !== existing.cardId) {
      track('cardId', cardId, existing.cardId)
      track(
        'paymentMethod',
        cardId ? 'card' : 'cash_bank',
        existing.paymentMethod,
      )
    }
    if (
      data.categoryId !== undefined &&
      data.categoryId !== existing.categoryId
    ) {
      track('categoryId', data.categoryId, existing.categoryId)
    }
    if (data.frequency !== undefined && data.frequency !== existing.frequency) {
      track('frequency', data.frequency, existing.frequency)
    }
    if (data.startDate !== undefined && data.startDate !== existing.startDate) {
      track('startDate', data.startDate, existing.startDate)
      // Mirror of the end-date branch below: the anchor must not move past
      // the effective end date — the new one when it arrives in the same
      // edit, otherwise the stored (unchanged) one. Without this, a
      // startDate-only edit past the unchanged end date would trip the
      // end_date ≥ start_date database check as a raw 500.
      const effectiveEnd = data.endDate ?? existing.endDate
      if (effectiveEnd !== null && data.startDate > effectiveEnd) {
        throw new AppError(
          'VALIDATION',
          'The start date must be on or before the end date.',
          {
            fieldErrors: {
              startDate: 'The start date must be on or before the end date.',
            },
          },
        )
      }
    }
    if (data.endDate !== undefined && data.endDate !== existing.endDate) {
      // The schema validates endDate ≥ startDate when both arrive; when only
      // the end date arrives, check it against the stored anchor.
      const effectiveStart = data.startDate ?? existing.startDate
      if (data.endDate !== null && data.endDate < effectiveStart) {
        throw new AppError(
          'VALIDATION',
          'The end date must be on or after the start date.',
          {
            fieldErrors: {
              endDate: 'The end date must be on or after the start date.',
            },
          },
        )
      }
      track('endDate', data.endDate, existing.endDate)
    }

    // Schedule edits never backfill (Architecture §6): move the generation
    // start forward to today, but never backwards past a future anchor.
    const scheduleChanged =
      changes.frequency !== undefined || changes.startDate !== undefined
    if (scheduleChanged) {
      const generateFromDate =
        existing.generateFromDate > today ? existing.generateFromDate : today
      if (generateFromDate !== existing.generateFromDate) {
        track('generateFromDate', generateFromDate, existing.generateFromDate)
      }
    }

    if (Object.keys(diff).length === 0) {
      // Nothing actually changed: no write, no revision (transactions precedent).
      return toDtoWithCount(
        scope,
        requireRule(await repo.findRuleWithCategoryById(scope, data.id, tx)),
        today,
        tx,
      )
    }

    await repo.updateRuleById(
      scope,
      data.id,
      { ...changes, updatedAt: now },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: RECURRING_RULE_ENTITY,
        entityId: data.id,
        action: 'update',
        diff,
        createdAt: now,
      },
      tx,
    )
    // A schedule edit (frequency / start_date / end_date) can create, move
    // or end TODAY's occurrence; amount/category/title/notes edits cannot.
    // Clear the day stamp only for schedule changes so the user's next
    // request re-runs the materialiser today (AC5.2/AC5.5, ADR-0008).
    if (
      changes.frequency !== undefined ||
      changes.startDate !== undefined ||
      changes.endDate !== undefined
    ) {
      await repo.clearRunStamp(scope, tx)
    }
    return toDtoWithCount(
      scope,
      requireRule(await repo.findRuleWithCategoryById(scope, data.id, tx)),
      today,
      tx,
    )
  })
}

/** Pauses a rule (AC5.5): generation stops today; the ledger is untouched. */
export async function pauseRule(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<RecurringRuleDto> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await lockLiveRule(scope, id, tx)
    assertNotCancelled(existing)
    if (existing.status === 'paused') {
      return toDtoWithCount(
        scope,
        requireRule(await repo.findRuleWithCategoryById(scope, id, tx)),
        today,
        tx,
      )
    }
    await repo.updateRuleById(
      scope,
      id,
      { status: 'paused', pausedOn: today, updatedAt: now },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: RECURRING_RULE_ENTITY,
        entityId: id,
        action: 'update',
        diff: {
          status: { before: existing.status, after: 'paused' },
          pausedOn: { before: existing.pausedOn, after: today },
        },
        createdAt: now,
      },
      tx,
    )
    return toDtoWithCount(
      scope,
      requireRule(await repo.findRuleWithCategoryById(scope, id, tx)),
      today,
      tx,
    )
  })
}

/**
 * Resumes a paused rule (AC5.5): active again, generating from TODAY —
 * the paused window never backfills (Architecture §6).
 */
export async function resumeRule(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<RecurringRuleDto> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await lockLiveRule(scope, id, tx)
    assertNotCancelled(existing)
    if (existing.status === 'active') {
      return toDtoWithCount(
        scope,
        requireRule(await repo.findRuleWithCategoryById(scope, id, tx)),
        today,
        tx,
      )
    }
    if (existing.cardId)
      await validateRuleCard(
        scope,
        existing.kind,
        existing.cardId,
        existing.currency,
        tx,
      )
    await repo.updateRuleById(
      scope,
      id,
      {
        status: 'active',
        generateFromDate: today,
        pausedOn: null,
        updatedAt: now,
      },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: RECURRING_RULE_ENTITY,
        entityId: id,
        action: 'update',
        diff: {
          status: { before: existing.status, after: 'active' },
          generateFromDate: {
            before: existing.generateFromDate,
            after: today,
          },
          pausedOn: { before: existing.pausedOn, after: null },
        },
        createdAt: now,
      },
      tx,
    )
    // AC5.5/ADR-0008: resuming can make TODAY the first due date again —
    // clear the day stamp so the freshness hook re-runs the materialiser
    // on the user's next request instead of waiting for tomorrow.
    await repo.clearRunStamp(scope, tx)
    return toDtoWithCount(
      scope,
      requireRule(await repo.findRuleWithCategoryById(scope, id, tx)),
      today,
      tx,
    )
  })
}

/**
 * Cancels a rule (AC5.5): final for the future, keeps history (the ledger
 * and its transactions are untouched). Terminal — see assertNotCancelled.
 */
export async function cancelRule(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<RecurringRuleDto> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await lockLiveRule(scope, id, tx)
    if (existing.status === 'cancelled') {
      // Already terminal: an idempotent no-op, not an error.
      return toDtoWithCount(
        scope,
        requireRule(await repo.findRuleWithCategoryById(scope, id, tx)),
        today,
        tx,
      )
    }
    await repo.updateRuleById(
      scope,
      id,
      { status: 'cancelled', cancelledOn: today, updatedAt: now },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: RECURRING_RULE_ENTITY,
        entityId: id,
        action: 'update',
        diff: {
          status: { before: existing.status, after: 'cancelled' },
          cancelledOn: { before: existing.cancelledOn, after: today },
        },
        createdAt: now,
      },
      tx,
    )
    return toDtoWithCount(
      scope,
      requireRule(await repo.findRuleWithCategoryById(scope, id, tx)),
      today,
      tx,
    )
  })
}

/**
 * Soft delete (AC5.10, ADR-0015): allowed ONLY while the rule has never
 * generated — anything else must be cancelled instead, and a cancelled rule
 * cannot even be deleted (terminal). The counts are in the error message so
 * the UI can explain the refusal.
 */
export async function deleteRule(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<RuleIdInput> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await lockLiveRule(scope, id, tx)
    assertNotCancelled(existing)
    const occurrences = await repo.countOccurrencesByRule(scope, id, tx)
    if (occurrences > 0) {
      throw new AppError(
        'CONFLICT',
        `This rule has generated ${occurrences} transaction(s). Cancel it instead of deleting it.`,
      )
    }
    if (!(await repo.softDeleteRuleById(scope, id, now, tx))) {
      throw new AppError('NOT_FOUND', 'Recurring rule not found.')
    }
    await repo.writeRevision(
      scope,
      {
        entityType: RECURRING_RULE_ENTITY,
        entityId: id,
        action: 'delete',
        diff: { deletedAt: { before: null, after: now.toISOString() } },
        createdAt: now,
      },
      tx,
    )
    return { id }
  })
}

/**
 * One rule's edit history (AC14.2): newest first, capped at REVISIONS_CAP.
 * Foreign ids return an empty list — never a leak (ADR-0004).
 */
export async function listRuleRevisions(
  scope: Scope,
  input: unknown,
): Promise<RevisionDto[]> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  const rows = await repo.listRuleRevisions(scope, id, REVISIONS_CAP)
  return rows.map(toRevisionDto)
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
 * Trash restore (AC14.1): un-soft-deletes a rule whose deleted_at is set.
 * Cancel is terminal (AC5.5), so a cancelled rule is refused even if a
 * deleted_at was set on it another way. Restoring never backfills (A5,
 * Architecture §6): an ACTIVE rule's generation restarts from today —
 * generate_from_date moves forward to max(generate_from_date, today), the
 * same rule resumeRule applies — and the run stamp is cleared so the
 * materialiser picks the rule up on the user's next request (AC14.3). A
 * paused rule returns paused. The revision row commits in the SAME
 * transaction (ADR-0015).
 */
export async function restoreRule(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<RecurringRuleDto> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockRuleById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Recurring rule not found.')
    if (!existing.deletedAt) {
      throw new AppError('CONFLICT', 'This rule is not in Trash.')
    }
    assertNotCancelled(existing)

    if (existing.status === 'active' && existing.cardId) {
      await validateRuleCard(
        scope,
        existing.kind,
        existing.cardId,
        existing.currency,
        tx,
      )
    }
    const generateFromDate =
      existing.status === 'active' && existing.generateFromDate < today
        ? today
        : existing.generateFromDate
    const updated = await repo.updateRuleById(
      scope,
      id,
      { deletedAt: null, generateFromDate, updatedAt: now },
      tx,
    )
    if (!updated) throw new AppError('NOT_FOUND', 'Recurring rule not found.')

    const diff: FieldDiff = {
      deletedAt: { before: existing.deletedAt.toISOString(), after: null },
    }
    if (generateFromDate !== existing.generateFromDate) {
      diff.generateFromDate = {
        before: existing.generateFromDate,
        after: generateFromDate,
      }
    }
    await repo.writeRevision(
      scope,
      {
        entityType: RECURRING_RULE_ENTITY,
        entityId: id,
        action: 'restore',
        diff,
        createdAt: now,
      },
      tx,
    )
    // The restored rule may be due TODAY — clear the stamp so the user's
    // next request re-runs the materialiser (AC5.2/ADR-0008, as resume).
    if (existing.status === 'active') {
      await repo.clearRunStamp(scope, tx)
    }
    return toDtoWithCount(
      scope,
      requireRule(await repo.findRuleWithCategoryById(scope, id, tx)),
      today,
      tx,
    )
  })
}

/**
 * Trash purge (AC14.1): hard-deletes an already soft-deleted rule. The
 * AC5.10 guard is re-asserted (a rule with ledger occurrences is refused) —
 * deleted rules never have any by definition (deleteRule refuses them), so
 * this is a state assert, not a UI constraint. No new revision row, exactly
 * like the transactions purge: the existing delete revision remains as the
 * audit trail and revision rows are never cascaded, so history outlives
 * the purge (ADR-0015).
 */
export async function purgeRule(
  scope: Scope,
  input: unknown,
): Promise<RuleIdInput> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockRuleById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Recurring rule not found.')
    if (!existing.deletedAt) {
      throw new AppError(
        'CONFLICT',
        'Move the rule to Trash before deleting it permanently.',
      )
    }
    const occurrences = await repo.countOccurrencesByRule(scope, id, tx)
    if (occurrences > 0) {
      throw new AppError(
        'CONFLICT',
        `This rule still has ${occurrences} ledger occurrence(s) and cannot be deleted.`,
      )
    }
    if (!(await repo.deleteRuleById(scope, id, tx))) {
      throw new AppError('NOT_FOUND', 'Recurring rule not found.')
    }
    return { id }
  })
}

/** One unified-Trash entry (AC14.1) — the shape the Trash page merges. */
export interface RuleTrashItem {
  entityType: typeof RECURRING_RULE_ENTITY
  entityId: string
  label: string
  /** ISO 8601 instant of the soft delete (the Trash list sorts on it). */
  deletedAt: string
  canRestore: boolean
  canPurge: boolean
}

/**
 * The rules' Trash list (AC14.1): trashed rules, newest deletion first,
 * capped at TRASH_CAP, with the restore/purge flags. canPurge mirrors the
 * purge guard: only rules without ledger occurrences (all of them, given
 * the AC5.10 delete rule — computed, not assumed).
 */
export async function listRuleTrash(scope: Scope): Promise<RuleTrashItem[]> {
  const rows = await repo.listDeletedRulesWithCategory(scope, TRASH_CAP)
  const counts = await repo.occurrenceCountsByRule(
    scope,
    rows.map((row) => row.rule.id),
  )
  return rows.map((row) => ({
    entityType: RECURRING_RULE_ENTITY,
    entityId: row.rule.id,
    label: row.rule.title,
    deletedAt: row.rule.deletedAt?.toISOString() ?? '',
    canRestore: row.rule.status !== 'cancelled',
    canPurge: (counts.get(row.rule.id) ?? 0) === 0,
  }))
}

/** The rules list (AC5.8): capped, with the unfiltered total. */
export async function listRules(
  scope: Scope,
  input: unknown,
  today: string,
): Promise<RecurringRulePage> {
  const query = parseRecurringInput(ruleFilters, input)
  const rows = await repo.listRulesWithCategory(scope, {
    ...query,
    limit: RULES_LIST_CAP,
  })
  const total = await repo.countRules(scope, query)
  const counts = await repo.occurrenceCountsByRule(
    scope,
    rows.map((row) => row.rule.id),
  )
  const items = rows
    .map((row) => toDto(row, counts.get(row.rule.id) ?? 0, today))
    .sort((a, b) => {
      // Next due first (rules without one last), then title, then id —
      // deterministic across reloads.
      if (a.nextDueDate === null && b.nextDueDate !== null) return 1
      if (a.nextDueDate !== null && b.nextDueDate === null) return -1
      if (a.nextDueDate !== null && b.nextDueDate !== null) {
        if (a.nextDueDate !== b.nextDueDate) {
          return a.nextDueDate < b.nextDueDate ? -1 : 1
        }
      }
      if (a.title !== b.title) return a.title < b.title ? -1 : 1
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
  return { items, total }
}

/** One rule (AC6.4: selecting a bill opens its rule). Trashed → 404. */
export async function getRule(
  scope: Scope,
  input: unknown,
  today: string,
): Promise<RecurringRuleDto> {
  const { id } = parseRecurringInput(ruleIdInput, input)
  const row = requireRule(await repo.findRuleWithCategoryById(scope, id))
  if (row.rule.deletedAt) {
    throw new AppError('NOT_FOUND', 'Recurring rule not found.')
  }
  return toDtoWithCount(scope, row, today)
}

/**
 * AC5.9 "Make recurring": read an owned, live transaction and return the
 * create-rule prefill. Draft only — the UI still submits createRule, which
 * re-checks category kind/archived/ownership itself.
 *
 * Layering note: this reads through the transactions REPO, the same
 * cross-feature seam materialize.ts already uses for ledger writes
 * (ADR-0007) — the transactions service exposes no single-row read.
 */
export async function getRuleDraftFromTransaction(
  scope: Scope,
  input: unknown,
): Promise<RuleDraft> {
  const { transactionId } = parseRecurringInput(
    draftFromTransactionInput,
    input,
  )
  const row = await txnRepo.findById(scope, transactionId)
  if (!row || row.transaction.deletedAt) {
    throw new AppError('NOT_FOUND', 'Transaction not found.')
  }
  const transaction = row.transaction
  // A repayment has no category and a refund reverses an earlier purchase:
  // neither is a schedule, so neither can seed a rule (ADR-0018).
  if (
    transaction.kind === 'transfer' ||
    transaction.isRefund ||
    !transaction.categoryId
  ) {
    throw new AppError(
      'VALIDATION',
      'Repayments and refunds cannot be made recurring.',
    )
  }
  return {
    transactionId: transaction.id,
    kind: transaction.kind,
    amountMinor: transaction.amountMinor,
    currency: transaction.currency,
    categoryId: transaction.categoryId,
    cardId: transaction.cardId,
    // Prefill from the note, truncated to the rule title cap BY CODE POINT
    // so a split surrogate pair can never break the form (materialise's
    // generatedNotes does the same).
    title:
      transaction.notes === null
        ? ''
        : [...transaction.notes].slice(0, 120).join(''),
    date: transaction.date,
    isRecurring: transaction.recurringRuleId !== null,
  }
}

/* ------------------------------------------------------------------ *
 * AC2.4 guard seam for the categories feature: archive/delete must be
 * refused while rules reference the category. Counts run inside the
 * caller's write transaction (executor) so the guard and the mutation
 * share one snapshot.
 * ------------------------------------------------------------------ */
export async function countRulesForCategory(
  scope: Scope,
  categoryId: string,
  executor?: repo.TransactionWrite,
): Promise<{ total: number; active: number }> {
  const [total, active] = await Promise.all([
    repo.countRulesByCategory(scope, categoryId, executor),
    repo.countActiveRulesByCategory(scope, categoryId, executor),
  ])
  return { total, active }
}
