/**
 * Goals service (task 6.3, AC11.1–AC11.3, Architecture §3): business rules,
 * ownership and the revision log. Framework-free (ADR-0013) —
 * server/functions.ts is the only framework-facing caller.
 *
 * Invariants:
 * - Goals are MANUAL trackers (AC11.3): entries move progress and NEVER
 *   create transactions — this service never touches the transactions
 *   tables, and goal_entries has no link into them at all.
 * - Archive is the only removal (AC11.2); there is no delete. Archive is
 *   allowed from active AND achieved (cleanup), idempotent when repeated.
 * - Achieve is a terminal milestone: an achieved goal can no longer be
 *   edited or receive entries; achieving twice is a no-op.
 * - Entries are stored SIGNED server-side: add → +paise, withdraw →
 *   −paise. The wire always carries the positive moved amount, so the sign
 *   decision never depends on client input.
 * - Every mutation and its revision row commit in ONE transaction
 *   (ADR-0015, entity types 'savings_goal' / 'goal_entry'); every `now` is
 *   injected so tests time-travel; "today" comes from the user's zone
 *   (ADR-0006) and required-monthly-saving is recomputed on read.
 */
import type { Scope } from '../../../db/owned'
import { DEFAULT_TIME_ZONE, todayIn } from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR } from '../../../lib/money'
import {
  goalProgressFraction,
  requiredMonthlySavingMinor,
} from '../progress'
import {
  createGoalInput,
  goalEntryInput,
  goalIdInput,
  updateGoalInput,
  type GoalDto,
} from '../schema'
import * as repo from './repo'
import type { GoalEntryRow, GoalProgressRow, GoalRow } from './repo'
import { parseGoalInput } from './validation'

/** entity_revisions discriminators for this feature. */
export const GOAL_ENTITY = 'savings_goal'
export const GOAL_ENTRY_ENTITY = 'goal_entry'

/** Iteration 1 is single-currency (INR); multi-currency is a later phase. */
const DEFAULT_CURRENCY = 'INR'

function requireGoal(row: GoalRow | undefined): GoalRow {
  if (!row) throw new AppError('NOT_FOUND', 'Goal not found.')
  return row
}

/** Re-checks the amount invariant (schema already parsed the raw string). */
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
  row: GoalRow,
  progress: GoalProgressRow,
  today: string,
): GoalDto {
  const remaining = row.targetMinor - progress.savedMinor
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    targetMinor: row.targetMinor,
    currency: row.currency,
    targetDate: row.targetDate,
    savedMinor: progress.savedMinor,
    remainingMinor: remaining,
    progressPercent: goalProgressFraction(progress.savedMinor, row.targetMinor),
    requiredMonthlySavingMinor: requiredMonthlySavingMinor({
      targetMinor: row.targetMinor,
      savedMinor: progress.savedMinor,
      targetDate: row.targetDate,
      today,
    }),
    entryCount: progress.entryCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function toDtoById(
  scope: Scope,
  id: string,
  today: string,
  tx?: repo.GoalWrite,
): Promise<GoalDto> {
  const row = requireGoal(await repo.findGoalById(scope, id, tx))
  const progress =
    tx !== undefined
      ? await repo.goalProgress(scope, id, tx)
      : ((await repo.listProgressByGoal(scope)).get(id) ?? {
          goalId: id,
          savedMinor: 0,
          entryCount: 0,
        })
  return toDto(row, progress, today)
}

/** "Today" in the goal owner's time zone (ADR-0006); a missing user row is
 * a 404, never a silent default. */
async function todayFor(scope: Scope, now: Date): Promise<string> {
  const timeZone = await repo.getUserTimeZone(scope)
  if (timeZone === undefined) {
    throw new AppError('NOT_FOUND', 'User not found.')
  }
  return todayIn(timeZone || DEFAULT_TIME_ZONE, now)
}

function snapshotDiff(row: GoalRow): Record<string, { before: null; after: unknown }> {
  return {
    name: { before: null, after: row.name },
    targetMinor: { before: null, after: row.targetMinor },
    currency: { before: null, after: row.currency },
    targetDate: { before: null, after: row.targetDate },
    status: { before: null, after: row.status },
  }
}

/** Creates a goal (AC11.1) with its create revision. */
export async function createGoal(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<GoalDto> {
  const data = parseGoalInput(createGoalInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const row = await repo.insertGoal(
      scope,
      {
        id: crypto.randomUUID(),
        name: data.name,
        targetMinor: data.target,
        currency: DEFAULT_CURRENCY,
        targetDate: data.targetDate ?? null,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: GOAL_ENTITY,
        entityId: row.id,
        action: 'create',
        diff: snapshotDiff(row),
        createdAt: now,
      },
      tx,
    )
    return toDto(row, { goalId: row.id, savedMinor: 0, entryCount: 0 }, today)
  })
}

/**
 * Edits name/target/target date (AC11.1). Refused on achieved (terminal)
 * and archived goals — restore does not exist in iteration 1.
 */
export async function updateGoal(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<GoalDto> {
  const data = parseGoalInput(updateGoalInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = requireGoal(await repo.lockGoalById(scope, data.id, tx))
    assertEditable(existing)
    const diff: Record<string, { before: unknown; after: unknown }> = {}
    if (data.name !== undefined && data.name !== existing.name) {
      diff.name = { before: existing.name, after: data.name }
    }
    if (data.target !== undefined && data.target !== existing.targetMinor) {
      diff.targetMinor = { before: existing.targetMinor, after: data.target }
    }
    if (data.targetDate !== undefined && data.targetDate !== existing.targetDate) {
      diff.targetDate = { before: existing.targetDate, after: data.targetDate }
    }
    if (Object.keys(diff).length === 0) {
      // Nothing actually changed: no write, no revision (transactions rule).
      return toDtoById(scope, data.id, today, tx)
    }
    const updated = await repo.updateGoalById(
      scope,
      data.id,
      {
        name: data.name,
        targetMinor: data.target,
        targetDate: data.targetDate,
        updatedAt: now,
      },
      tx,
    )
    if (!updated) throw new AppError('NOT_FOUND', 'Goal not found.')
    await repo.writeRevision(
      scope,
      {
        entityType: GOAL_ENTITY,
        entityId: data.id,
        action: 'update',
        diff,
        createdAt: now,
      },
      tx,
    )
    return toDto(updated, await repo.goalProgress(scope, data.id, tx), today)
  })
}

/** Only ACTIVE goals accept edits and entries; achieved is terminal. */
function assertEditable(row: GoalRow): void {
  if (row.status === 'achieved') {
    throw new AppError(
      'CONFLICT',
      'This goal is already achieved and can no longer change.',
    )
  }
  if (row.status === 'archived') {
    throw new AppError('CONFLICT', 'This goal is archived.')
  }
}

/** Archive (AC11.2): the only removal; idempotent when already archived. */
export async function archiveGoal(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<GoalDto> {
  const { id } = parseGoalInput(goalIdInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = requireGoal(await repo.lockGoalById(scope, id, tx))
    if (existing.status === 'archived') return toDtoById(scope, id, today, tx)
    const updated = await repo.updateGoalById(
      scope,
      id,
      { status: 'archived', updatedAt: now },
      tx,
    )
    if (!updated) throw new AppError('NOT_FOUND', 'Goal not found.')
    await repo.writeRevision(
      scope,
      {
        entityType: GOAL_ENTITY,
        entityId: id,
        action: 'delete',
        diff: { status: { before: existing.status, after: 'archived' } },
        createdAt: now,
      },
      tx,
    )
    return toDto(updated, await repo.goalProgress(scope, id, tx), today)
  })
}

/**
 * Marks the goal achieved (AC11.1) — a terminal, manual milestone: it does
 * not require full funding and cannot be undone; achieving twice is a
 * no-op. Archived goals cannot be achieved.
 */
export async function achieveGoal(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<GoalDto> {
  const { id } = parseGoalInput(goalIdInput, input)
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = requireGoal(await repo.lockGoalById(scope, id, tx))
    if (existing.status === 'achieved') return toDtoById(scope, id, today, tx)
    if (existing.status === 'archived') {
      throw new AppError('CONFLICT', 'This goal is archived.')
    }
    const updated = await repo.updateGoalById(
      scope,
      id,
      { status: 'achieved', updatedAt: now },
      tx,
    )
    if (!updated) throw new AppError('NOT_FOUND', 'Goal not found.')
    await repo.writeRevision(
      scope,
      {
        entityType: GOAL_ENTITY,
        entityId: id,
        action: 'update',
        diff: { status: { before: existing.status, after: 'achieved' } },
        createdAt: now,
      },
      tx,
    )
    return toDto(updated, await repo.goalProgress(scope, id, tx), today)
  })
}

/**
 * One entry, signed by `kind` (AC11.1): add → +paise, withdraw → −paise.
 * The row's revision documents the signed amount. Progress and the goal
 * DTO are refreshed in the same transaction. Entries NEVER create
 * transactions (AC11.3) — nothing here touches them.
 */
async function recordEntry(
  scope: Scope,
  input: unknown,
  now: Date,
  kind: 'add' | 'withdraw',
): Promise<GoalDto> {
  const data = parseGoalInput(goalEntryInput, input)
  assertAmount(data.amount)
  const signed = kind === 'add' ? data.amount : -data.amount
  const today = await todayFor(scope, now)
  return repo.inWriteTransaction(scope, async (tx) => {
    const goal = requireGoal(await repo.lockGoalById(scope, data.goalId, tx))
    assertEditable(goal)
    const entry: GoalEntryRow = await repo.insertEntry(
      scope,
      {
        id: crypto.randomUUID(),
        goalId: goal.id,
        amountMinor: signed,
        date: data.date,
        note: data.note ?? null,
        createdAt: now,
        updatedAt: now,
      },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: GOAL_ENTRY_ENTITY,
        entityId: entry.id,
        action: 'create',
        diff: {
          goalId: { before: null, after: entry.goalId },
          amountMinor: { before: null, after: entry.amountMinor },
          date: { before: null, after: entry.date },
          note: { before: null, after: entry.note },
        },
        createdAt: now,
      },
      tx,
    )
    return toDto(goal, await repo.goalProgress(scope, goal.id, tx), today)
  })
}

export function addGoalEntry(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<GoalDto> {
  return recordEntry(scope, input, now, 'add')
}

export function withdrawGoalEntry(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<GoalDto> {
  return recordEntry(scope, input, now, 'withdraw')
}

/**
 * The goals list with live progress (AC11.1): signed sums per goal from one
 * grouped SQL aggregate; `required` is computed against `today` (injected
 * server-side in the user's zone). Archived goals are included — the UI
 * filters by status.
 */
export async function listGoals(scope: Scope, today: string): Promise<GoalDto[]> {
  const [rows, progress] = await Promise.all([
    repo.listGoals(scope),
    repo.listProgressByGoal(scope),
  ])
  return rows.map((row) =>
    toDto(
      row,
      progress.get(row.id) ?? { goalId: row.id, savedMinor: 0, entryCount: 0 },
      today,
    ),
  )
}
