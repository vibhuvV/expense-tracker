/**
 * Net worth service (task 7.1, AC10.1–AC10.6, Architecture §3): business
 * rules, ownership and the revision log. Framework-free (ADR-0013) —
 * server/functions.ts is the only framework-facing caller, and the Phase 8
 * health score consumes the typed `getSeries` seam, not the repo.
 *
 * Invariants:
 * - An account is the user's own (foreign/missing → NOT_FOUND, never a
 *   leak). Currency is the SERVICE's single-currency default (INR) — never
 *   client input, matching budgets (iteration 1).
 * - Archive is soft (ADR-0015): archived accounts leave the CURRENT totals
 *   but stay in every historical view (AC10.4); archiving twice is a no-op.
 * - Balances are SIGNED (liabilities negative, zero legitimate) and are
 *   re-checked as safe integers in range after the Zod parse.
 * - `upsertSnapshots` saves one DATE for ALL accounts in ONE transaction:
 *   per (account, date) it inserts, overwrites (an AC10.2 correction, with
 *   an 'update' revision whose diff keeps the old value) or no-ops an
 *   identical re-save — so saving today twice leaves exactly ONE row per
 *   account (the acceptance test).
 * - Snapshots always carry the account's currency — never input — so a
 *   per-currency total can never mix currencies (ADR-0005).
 * - Every mutation and its revisions commit in ONE transaction; every `now`
 *   is injected so tests time-travel; "today" comes from the user's zone
 *   (ADR-0006).
 */
import type { Scope } from '../../../db/owned'
import { DEFAULT_TIME_ZONE, monthRange, shiftMonth, todayIn } from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { MAX_AMOUNT_MINOR } from '../../../lib/money'
import {
  assembleCurrencyTotals,
  assembleSeriesPoints,
} from '../assemble'
import {
  archiveAccountInput,
  createAccountInput,
  saveSnapshotsInput,
  seriesQueryInput,
  snapshotsListInput,
  updateAccountInput,
  type AccountDto,
  type CurrencyTotals,
  type NetWorthCurrent,
  type NetWorthSeries,
  type SaveSnapshotsResult,
  type SnapshotDto,
} from '../schema'
import * as repo from './repo'
import type { AccountWithBalanceRow } from './repo'
import { parseNetWorthInput } from './validation'

/** entity_revisions discriminators for this feature (ADR-0015). */
export const NET_WORTH_ACCOUNT_ENTITY = 'net_worth_account'
export const NET_WORTH_SNAPSHOT_ENTITY = 'net_worth_snapshot'

/** Iteration 1 is single-currency (INR); multi-currency is a later phase. */
const DEFAULT_CURRENCY = 'INR'

/** Default chart length (whole months back from today's month). */
export const DEFAULT_SERIES_MONTHS = 12

/** Field-level revision payload: { [field]: { before, after } } (ADR-0015). */
type FieldDiff = Record<string, { before: unknown; after: unknown }>

function toAccountDto(row: repo.AccountRow): AccountDto {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    kind: row.kind,
    currency: row.currency,
    sortOrder: row.sortOrder,
    notes: row.notes,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** Re-checks the invariant the database also enforces (the range check):
 * signed, integer, within the exact-representation ceiling (ADR-0005). */
function assertBalance(balanceMinor: number): void {
  if (
    !Number.isSafeInteger(balanceMinor) ||
    Math.abs(balanceMinor) > MAX_AMOUNT_MINOR
  ) {
    throw new AppError('VALIDATION', 'Enter a valid balance.', {
      fieldErrors: { balance: 'Enter a valid balance.' },
    })
  }
}

/** "Today" in the account owner's time zone (ADR-0006); a missing user row
 * is a 404, never a silent default. */
async function todayFor(scope: Scope, now: Date): Promise<string> {
  const timeZone = await repo.getUserTimeZone(scope)
  if (timeZone === undefined) {
    throw new AppError('NOT_FOUND', 'User not found.')
  }
  return todayIn(timeZone || DEFAULT_TIME_ZONE, now)
}

/**
 * AC10.1: create an account. Appends to the end of the page (sortOrder =
 * current max + 1) and writes one 'create' revision.
 */
export async function createAccount(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<AccountDto> {
  const data = parseNetWorthInput(createAccountInput, input)
  // The max+1 read happens INSIDE the advisory-locked transaction: taken
  // outside, two concurrent creates by one user could both read the same
  // max and insert duplicate sort_order values.
  return repo.inWriteTransaction(scope, async (tx) => {
    const sortOrder = await repo.nextSortOrder(scope, tx)
    const row = await repo.insertAccount(
      scope,
      {
        id: crypto.randomUUID(),
        name: data.name,
        type: data.type,
        kind: data.kind,
        currency: DEFAULT_CURRENCY,
        sortOrder,
        notes: data.notes ?? null,
        createdAt: now,
        updatedAt: now,
      },
      tx,
    )
    await repo.writeRevision(
      scope,
      {
        entityType: NET_WORTH_ACCOUNT_ENTITY,
        entityId: row.id,
        action: 'create',
        diff: {
          name: { before: null, after: row.name },
          type: { before: null, after: row.type },
          kind: { before: null, after: row.kind },
          currency: { before: null, after: row.currency },
          notes: { before: null, after: row.notes },
        },
        createdAt: now,
      },
      tx,
    )
    return toAccountDto(row)
  })
}

/**
 * AC10.1: rename / re-classify / edit notes. Provided fields replace,
 * omitted keep, `notes: null` clears. Fields that do not change anything
 * write nothing (no-op returns the row without a revision).
 */
export async function updateAccount(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<AccountDto> {
  const data = parseNetWorthInput(updateAccountInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockAccountById(scope, data.id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Account not found.')

    const changes: Partial<repo.NewAccount> = { updatedAt: now }
    const diff: FieldDiff = {}
    if (data.name !== undefined && data.name !== existing.name) {
      changes.name = data.name
      diff.name = { before: existing.name, after: data.name }
    }
    if (data.type !== undefined && data.type !== existing.type) {
      changes.type = data.type
      diff.type = { before: existing.type, after: data.type }
    }
    if (data.kind !== undefined && data.kind !== existing.kind) {
      changes.kind = data.kind
      diff.kind = { before: existing.kind, after: data.kind }
    }
    if (data.notes !== undefined && data.notes !== existing.notes) {
      changes.notes = data.notes
      diff.notes = { before: existing.notes, after: data.notes }
    }

    // Nothing actually changes → no write, no revision (budgets precedent).
    if (Object.keys(diff).length === 0) return toAccountDto(existing)

    const updated = await repo.updateAccountById(scope, data.id, changes, tx)
    if (!updated) throw new AppError('NOT_FOUND', 'Account not found.')
    await repo.writeRevision(
      scope,
      {
        entityType: NET_WORTH_ACCOUNT_ENTITY,
        entityId: updated.id,
        action: 'update',
        diff,
        createdAt: now,
      },
      tx,
    )
    return toAccountDto(updated)
  })
}

/**
 * AC10.1: soft-archive. The account leaves the current totals but its
 * snapshots stay in the history and series forever. Idempotent: archiving
 * an archived account returns it without a second revision.
 */
export async function archiveAccount(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<AccountDto> {
  const { id } = parseNetWorthInput(archiveAccountInput, input)
  return repo.inWriteTransaction(scope, async (tx) => {
    const existing = await repo.lockAccountById(scope, id, tx)
    if (!existing) throw new AppError('NOT_FOUND', 'Account not found.')
    if (existing.archivedAt) return toAccountDto(existing)

    const archived = await repo.archiveAccountById(scope, id, now, tx)
    if (!archived) throw new AppError('NOT_FOUND', 'Account not found.')
    await repo.writeRevision(
      scope,
      {
        entityType: NET_WORTH_ACCOUNT_ENTITY,
        entityId: id,
        action: 'delete',
        diff: {
          archivedAt: { before: null, after: now.toISOString() },
        },
        createdAt: now,
      },
      tx,
    )
    return toAccountDto(archived)
  })
}

/**
 * AC10.2: save one date's balances for ALL the listed accounts in one
 * call/transaction. Per (account, date): insert, or overwrite when the
 * value changed (a 'update' revision keeps the previous balance), or no-op
 * when identical — re-saving today leaves exactly one row per account.
 */
export async function upsertSnapshots(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<SaveSnapshotsResult> {
  const data = parseNetWorthInput(saveSnapshotsInput, input)
  const asOfDate = data.asOfDate ?? (await todayFor(scope, now))
  for (const entry of data.balances) assertBalance(entry.balance)

  // One balance per account per call: a duplicate would silently make the
  // outcome order-dependent, so refuse it up front.
  const seen = new Set<string>()
  for (const entry of data.balances) {
    if (seen.has(entry.accountId)) {
      throw new AppError('VALIDATION', 'Each account may appear once.', {
        fieldErrors: { balances: 'This account is listed more than once.' },
      })
    }
    seen.add(entry.accountId)
  }

  let created = 0
  let updated = 0
  let unchanged = 0
  await repo.inWriteTransaction(scope, async (tx) => {
    for (const entry of data.balances) {
      const account = await repo.lockAccountById(scope, entry.accountId, tx)
      if (!account) throw new AppError('NOT_FOUND', 'Account not found.')
      if (account.archivedAt) {
        throw new AppError(
          'VALIDATION',
          'This account is archived.',
          { fieldErrors: { balances: 'This account is archived.' } },
        )
      }

      const existing = await repo.lockSnapshot(
        scope,
        entry.accountId,
        asOfDate,
        tx,
      )
      if (existing) {
        const changed =
          existing.balanceMinor !== entry.balance ||
          existing.currency !== account.currency
        if (!changed) {
          unchanged += 1
          continue
        }
        await repo.updateSnapshotById(
          scope,
          existing.id,
          { balanceMinor: entry.balance, currency: account.currency, updatedAt: now },
          tx,
        )
        await repo.writeRevision(
          scope,
          {
            entityType: NET_WORTH_SNAPSHOT_ENTITY,
            entityId: existing.id,
            action: 'update',
            diff: {
              balanceMinor: {
                before: existing.balanceMinor,
                after: entry.balance,
              },
            },
            createdAt: now,
          },
          tx,
        )
        updated += 1
        continue
      }

      const row = await repo.insertSnapshot(
        scope,
        {
          id: crypto.randomUUID(),
          accountId: entry.accountId,
          asOfDate,
          balanceMinor: entry.balance,
          currency: account.currency,
          createdAt: now,
          updatedAt: now,
        },
        tx,
      )
      await repo.writeRevision(
        scope,
        {
          entityType: NET_WORTH_SNAPSHOT_ENTITY,
          entityId: row.id,
          action: 'create',
          diff: {
            accountId: { before: null, after: row.accountId },
            asOfDate: { before: null, after: row.asOfDate },
            balanceMinor: { before: null, after: row.balanceMinor },
            currency: { before: null, after: row.currency },
          },
          createdAt: now,
        },
        tx,
      )
      created += 1
    }
  })

  return { asOfDate, created, updated, unchanged }
}

/** Maps the page's account rows (LEFT-JOIN nulls already normalised). */
function toAccountWithBalance(row: AccountWithBalanceRow) {
  return {
    ...toAccountDto(row),
    currentBalanceMinor: row.currentBalanceMinor,
    lastSnapshotDate: row.lastSnapshotDate,
  }
}

/**
 * The accounts page read model (AC10.3/AC10.6): every account (archived
 * flagged, with its balance when it has one) plus per-currency totals that
 * EXCLUDE archived accounts. Everything is as-of today in the user's zone.
 */
export async function getCurrentView(
  scope: Scope,
  now: Date,
): Promise<NetWorthCurrent> {
  const today = await todayFor(scope, now)
  const [accountRows, totalRows] = await Promise.all([
    repo.listAccountsWithBalance(scope, today),
    repo.listCurrentTotals(scope, today),
  ])
  const totals: CurrencyTotals[] = assembleCurrencyTotals(
    totalRows.map((row) => ({
      currency: row.currency,
      type: row.type,
      total: row.total,
    })),
  )
  return {
    asOfDate: today,
    accounts: accountRows.map(toAccountWithBalance),
    totals,
  }
}

/**
 * The monthly as-of series (AC10.4): `months` whole months back from
 * today's month, each point the per-currency totals as of that month's end
 * (clamped at today). Months before any account's first snapshot have no
 * point — the shape is documented on the DTO.
 */
export async function getSeries(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<NetWorthSeries> {
  const { months } = parseNetWorthInput(seriesQueryInput, input)
  const span = months ?? DEFAULT_SERIES_MONTHS
  const today = await todayFor(scope, now)
  const todayMonth = today.slice(0, 7)
  const rows = await repo.listMonthlySeries(scope, {
    start: monthRange(shiftMonth(todayMonth, -(span - 1))).start,
    end: monthRange(todayMonth).start,
    today,
  })
  return { points: assembleSeriesPoints(rows) }
}

/** The history table's recent snapshots (newest first, bounded). */
export async function listSnapshots(
  scope: Scope,
  input: unknown,
): Promise<SnapshotDto[]> {
  const { limit } = parseNetWorthInput(snapshotsListInput, input)
  const rows = await repo.listSnapshots(scope, limit ?? 100)
  return rows.map((row) => ({
    accountId: row.accountId,
    accountName: row.accountName,
    asOfDate: row.asOfDate,
    balanceMinor: row.balanceMinor,
    currency: row.currency,
    createdAt: row.createdAt.toISOString(),
  }))
}
