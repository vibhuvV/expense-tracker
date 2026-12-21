/**
 * The recurring materialiser (task 4.3 — Architecture §6, ADR-0007/0008).
 *
 * Turns due schedule dates into REAL, editable transactions. Idempotent by
 * construction: for each due date the LEDGER row (recurring_occurrences,
 * unique (rule_id, due_date)) is inserted first with ON CONFLICT DO NOTHING;
 * only an inserted row posts its transaction — inside the SAME database
 * transaction, together with its "created" revision (ADR-0015) and the
 * ledger→transaction link. Re-runs, races and weeks of missed days can
 * therefore never duplicate a transaction, and a generated transaction the
 * user later edits, deletes or purges is never regenerated: its ledger row
 * remains.
 *
 * Failure isolation: each rule materialises in its OWN database transaction.
 * A rule that throws is logged (rule id + error class ONLY — never amounts,
 * titles or emails), rolled back, counted and retried the next day; it can
 * never abort the other rules or the day stamp (Architecture §6).
 *
 * Day stamp: users.last_recurring_run_on short-circuits a second call for
 * the same user-day. The session freshness hook (src/server/server-fn.ts)
 * checks the same value straight from the session first, so the steady-state
 * cost of the guard on ordinary requests is zero; this self-check covers the
 * cron route and the dev runner, which have no session.
 *
 * `now` is always injected — tests time-travel instead of wall-clocking
 * (ADR-0006). "Today" is computed once per run in the user's time zone via
 * todayIn; due dates come from the pure engine (engine/schedule.ts).
 */
import type { Scope } from '../../../db/owned'
import { DEFAULT_TIME_ZONE, todayIn } from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { logger } from '../../../lib/logger'
import * as txnRepo from '../../transactions/server/repo'
import type { NewTransaction } from '../../transactions/server/repo'
import { TRANSACTION_ENTITY } from '../../transactions/server/service'
import { dueDatesForRule, type RuleWindow } from '../engine/schedule'
import * as repo from './repo'
import type { RecurringRuleRow } from './repo'

/** Counts returned to the freshness hook, the cron route and the dev runner. */
export interface MaterializeResult {
  /** Active, non-deleted rules examined for this user. */
  rulesProcessed: number
  transactionsCreated: number
  /** Rules that threw and were skipped (they retry on the next run). */
  failedRules: number
  /** True when users.last_recurring_run_on already equals today. */
  skipped: boolean
}

/** Aggregate summary of a full run (cron route / dev runner); no PII. */
export interface MaterializeAllResult {
  usersProcessed: number
  usersFailed: number
  transactionsCreated: number
  failedRules: number
}

function toRuleWindow(rule: RecurringRuleRow): RuleWindow {
  return {
    status: rule.status,
    frequency: rule.frequency,
    startDate: rule.startDate,
    endDate: rule.endDate,
    generateFromDate: rule.generateFromDate,
  }
}

/**
 * The generated transaction's note: `from rule “<title>”`, with the rule's
 * own notes appended after an em dash. Truncated to the transactions.notes
 * cap (500 chars) BY CODE POINT, so a split surrogate pair can never reach
 * Postgres as invalid UTF-8.
 */
function generatedNotes(rule: RecurringRuleRow): string {
  const label = `from rule “${rule.title}”`
  const withNotes =
    rule.notes === null || rule.notes === ''
      ? label
      : `${label} — ${rule.notes}`
  return withNotes.length <= 500
    ? withNotes
    : [...withNotes].slice(0, 500).join('')
}

/** Create-revision diff: the same field shape every other create writes. */
function createRevisionDiff(
  values: NewTransaction,
): Record<
  string,
  { before: null; after: string | number | boolean | string[] | null }
> {
  const snapshot: Record<string, string | number | boolean | string[] | null> =
    {
      kind: values.kind,
      amountMinor: values.amountMinor,
      currency: values.currency,
      date: values.date,
      categoryId: values.categoryId ?? null,
      // The rule's payment facts, exactly as this occurrence stored them; a
      // legacy rule without a method posts as an unknown-method expense.
      paymentMethod: values.paymentMethod ?? null,
      cardId: values.cardId ?? null,
      isRefund: values.isRefund ?? false,
      isInvestment: values.isInvestment ?? false,
      notes: values.notes ?? null,
      tags: [],
    }
  const diff: Record<
    string,
    { before: null; after: string | number | boolean | string[] | null }
  > = {}
  for (const [field, after] of Object.entries(snapshot)) {
    diff[field] = { before: null, after }
  }
  return diff
}

/** Logging rule (Architecture §9): error class only, never the message. */
function errorClassOf(error: unknown): string {
  return error instanceof Error ? error.name : 'Unknown'
}

/**
 * Materialises every due occurrence of the user's active rules as of
 * `now` (Architecture §6). See the module head for the ledger-first
 * mechanics and the failure-isolation contract.
 */
export async function materializeForUser(
  scope: Scope,
  now: Date,
): Promise<MaterializeResult> {
  const runState = await repo.getUserRunState(scope)
  if (!runState) throw new AppError('NOT_FOUND', 'User not found.')

  const today = todayIn(runState.timeZone || DEFAULT_TIME_ZONE, now)
  // NULL (cleared by a rule create/resume/schedule-edit — see repo
  // clearRunStamp) is NOT today: it reads as "not run" and re-runs.
  if (runState.lastRunOn === today) {
    return {
      rulesProcessed: 0,
      transactionsCreated: 0,
      failedRules: 0,
      skipped: true,
    }
  }

  const rules = await repo.listActiveRules(scope)
  let transactionsCreated = 0
  let failedRules = 0

  for (const candidate of rules) {
    if (dueDatesForRule(toRuleWindow(candidate), today).length === 0) continue
    try {
      // One database transaction PER RULE (Architecture §6): ledger rows,
      // transactions, revisions and links commit or roll back together.
      transactionsCreated += await txnRepo.inWriteTransaction(
        scope,
        async (tx) => {
          // The rule may have changed since the discovery query. Post from
          // the locked rule so a concurrent reassignment cannot use the old card.
          const rule = await repo.lockRuleById(scope, candidate.id, tx)
          if (!rule || rule.deletedAt || rule.status !== 'active') return 0
          const snapshot = await repo.findRuleWithCategoryById(
            scope,
            rule.id,
            tx,
          )
          if (!snapshot?.category)
            throw new AppError('NOT_FOUND', 'Category not found.')
          let posted = 0
          for (const dueDate of dueDatesForRule(toRuleWindow(rule), today)) {
            const occurrence = await repo.insertOccurrence(
              scope,
              {
                ruleId: rule.id,
                dueDate,
                amountMinor: rule.amountMinor,
                currency: rule.currency,
              },
              tx,
            )
            // Already in the ledger → its transaction exists (or existed):
            // history is a snapshot and is never regenerated (ADR-0007).
            if (!occurrence) continue
            const values: NewTransaction = {
              id: crypto.randomUUID(),
              kind: rule.kind,
              amountMinor: rule.amountMinor,
              currency: rule.currency,
              date: dueDate,
              categoryId: rule.categoryId,
              isInvestment: snapshot.category.isInvestment,
              // The occurrence carries the rule's payment facts as they are
              // today; a generated row is a snapshot (ADR-0007). The ledger's
              // unique (rule, due date) key posts each occurrence exactly once.
              paymentMethod: rule.paymentMethod,
              cardId: rule.cardId,
              notes: generatedNotes(rule),
              recurringRuleId: rule.id,
              recurringOccurrenceId: occurrence.id,
              createdAt: now,
              updatedAt: now,
            }
            const row = await txnRepo.insertTransaction(scope, values, tx)
            await txnRepo.writeRevision(
              scope,
              {
                entityType: TRANSACTION_ENTITY,
                entityId: row.id,
                action: 'create',
                diff: createRevisionDiff(values),
                createdAt: now,
              },
              tx,
            )
            await repo.linkOccurrenceTransaction(
              scope,
              occurrence.id,
              row.id,
              tx,
            )
            posted += 1
          }
          return posted
        },
      )
    } catch (error) {
      // Rule id + error class ONLY — amounts, titles and emails never log.
      failedRules += 1
      logger.error(`recurring materialisation skipped rule ${candidate.id}`, {
        errorClass: errorClassOf(error),
      })
    }
  }

  // The run happened: stamp even when rules failed (Architecture §6), so a
  // broken rule cannot re-run the whole day on every request. Failed rules
  // self-heal tomorrow: their ledger rows never committed.
  await repo.stampLastRun(scope, today)

  return {
    rulesProcessed: rules.length,
    transactionsCreated,
    failedRules,
    skipped: false,
  }
}

/**
 * Materialises EVERY user that has an active rule, ONE USER SCOPE AT A TIME
 * (ADR-0008) — the code path behind POST /api/cron/recurring and
 * `pnpm recurring:run`. A user that fails wholesale (e.g. database hiccup)
 * is logged, counted and skipped, never blocking the others.
 */
export async function materializeForAllUsers(
  now: Date,
): Promise<MaterializeAllResult> {
  const userIds = await repo.listUserIdsWithActiveRules()
  let usersFailed = 0
  let transactionsCreated = 0
  let failedRules = 0

  for (const userId of userIds) {
    try {
      const result = await materializeForUser({ userId }, now)
      transactionsCreated += result.transactionsCreated
      failedRules += result.failedRules
    } catch (error) {
      usersFailed += 1
      logger.error(`recurring materialisation failed for user ${userId}`, {
        errorClass: errorClassOf(error),
      })
    }
  }

  return {
    usersProcessed: userIds.length,
    usersFailed,
    transactionsCreated,
    failedRules,
  }
}
