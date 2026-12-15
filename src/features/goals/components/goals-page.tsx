import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Target, Trophy } from 'lucide-react'
import { useId } from 'react'

import { TooltipButton } from '../../../components/tooltip-button'
import { ConfirmDialog } from '../../../components/confirm-dialog'
import { EmptyState } from '../../../components/empty-state'
import { formatDay } from '../../../components/format'
import { Money } from '../../../components/money'
import { PageHeader } from '../../../components/page-header'
import { SkeletonList } from '../../../components/loading-skeleton'
import { useDateFormat } from '../../../hooks/use-date-format'
import { useFlash } from '../../../hooks/use-flash'
import { formatMoney } from '../../../lib/money'
import { invalidateGoals, goalsQuery } from '../client/queries'
import { readGoalError } from '../client/request-error'
import type { GoalDto } from '../schema'
import {
  achieveGoal,
  addGoalEntry,
  archiveGoal,
  createGoal,
  updateGoal,
  withdrawGoalEntry,
} from '../server/functions'
import { GoalDialog, type GoalDialogPayload } from './goal-dialog'
import { GoalHistoryDialog } from './goal-history-dialog'
import {
  GoalEntryDialog,
  type GoalEntryKind,
  type GoalEntryPayload,
} from './goal-entry-dialog'

interface GoalsPageProps {
  userId: string
  /** Server-provided today (route loader) — date anchors never derive. */
  today: string
}

/**
 * The goals page (AC11.1–AC11.3): goal cards with progress, the required
 * monthly saving (the server computes it against its own today — null for
 * past/absent target dates), add/withdraw entries, achieve and archive.
 * Archived goals leave the page — they can be restored from Trash — so
 * the page stays an active workspace.
 */
export function GoalsPage({ userId, today }: GoalsPageProps) {
  const client = useQueryClient()
  const style = useDateFormat()
  const [flashMessage, flash] = useFlash()

  const query = useQuery(goalsQuery(userId))
  const refresh = () => invalidateGoals(client, userId)

  const saveGoal = useMutation({
    // The RAW amount string travels untouched: the goal input schema
    // parses it into paise exactly once, server-side (ADR-0005). The
    // dialog maps server refusals into its own fields, so errors are
    // rethrown unmapped on purpose.
    mutationFn: async (payload: GoalDialogPayload) => {
      if (payload.kind === 'create') {
        return createGoal({
          data: {
            name: payload.name,
            target: payload.target,
            ...(payload.targetDate !== undefined
              ? { targetDate: payload.targetDate }
              : {}),
          },
        })
      }
      // The edit sends only the changed fields; `targetDate: null` CLEARS
      // the date, an omitted key keeps it (the dialog decides which).
      const changes: {
        id: string
        name?: string
        target?: string
        targetDate?: string | null
      } = { id: payload.id }
      if (payload.changes.name !== undefined)
        changes.name = payload.changes.name
      if (payload.changes.target !== undefined)
        changes.target = payload.changes.target
      if (payload.changes.targetDate !== undefined)
        changes.targetDate = payload.changes.targetDate
      return updateGoal({ data: changes })
    },
    onSuccess: async (_dto, payload) => {
      await refresh()
      flash(payload.kind === 'create' ? 'Goal created.' : 'Goal updated.')
    },
  })

  const recordEntry = useMutation({
    // Always the POSITIVE moved amount — the withdraw server function
    // negates it server-side (AC11.1). Errors are mapped by the entry
    // dialog, which owns its own fields, so they are rethrown unmapped.
    mutationFn: async (input: {
      kind: GoalEntryKind
      name: string
      payload: GoalEntryPayload
    }) => {
      const fn = input.kind === 'withdraw' ? withdrawGoalEntry : addGoalEntry
      return fn({ data: input.payload })
    },
    onSuccess: async (_dto, input) => {
      await refresh()
      flash(
        input.kind === 'withdraw'
          ? `Withdrew from ${input.name}.`
          : `Added funds to ${input.name}.`,
      )
    },
  })

  const archive = useMutation({
    mutationFn: async (input: { id: string; name: string }) => {
      try {
        return await archiveGoal({ data: { id: input.id } })
      } catch (error) {
        throw new Error(
          (await readGoalError(error, 'Could not archive the goal. Try again.'))
            .message,
        )
      }
    },
    onSuccess: async (_dto, variables) => {
      await refresh()
      flash(`Archived ${variables.name}.`)
    },
  })

  const achieve = useMutation({
    mutationFn: async (input: { id: string; name: string }) => {
      try {
        return await achieveGoal({ data: { id: input.id } })
      } catch (error) {
        throw new Error(
          (await readGoalError(error, 'Could not update the goal. Try again.'))
            .message,
        )
      }
    },
    onSuccess: async (_dto, variables) => {
      await refresh()
      flash(`Marked ${variables.name} as achieved.`)
    },
  })

  const busy =
    saveGoal.isPending ||
    recordEntry.isPending ||
    archive.isPending ||
    achieve.isPending

  const goals = query.data ?? []
  const active = goals.filter((goal) => goal.status === 'active')
  const achieved = goals.filter((goal) => goal.status === 'achieved')

  return (
    <>
      <PageHeader
        title="Goals"
        description="Save towards what matters."
        actions={
          <GoalDialog
            today={today}
            disabled={busy}
            onSave={(payload) => saveGoal.mutateAsync(payload)}
          />
        }
      />

      {query.isPending && (
        <div role="status">
          <span className="sr-only">Loading goals…</span>
          <SkeletonList rows={3} />
        </div>
      )}

      {(query.isError || archive.isError || achieve.isError) && (
        <div className="alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">
            {query.error?.message ??
              archive.error?.message ??
              achieve.error?.message}
          </p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetching || busy}
            onClick={() => {
              archive.reset()
              achieve.reset()
              void query.refetch()
            }}
          >
            {query.isError ? 'Try again' : 'Refresh list'}
          </button>
        </div>
      )}

      {/* ONE canonical create trigger — the header action (the budgets
          precedent). A second, empty-state copy of the dialog made the
          unscoped 'New goal' e2e click a strict-mode coin flip. */}
      {query.isSuccess && active.length === 0 && achieved.length === 0 && (
        <EmptyState
          icon={Target}
          title="No goals yet"
          body="Create a goal with a target amount — and an optional target date to see how much to save each month. Press New goal above."
        />
      )}

      {active.length > 0 && (
        <section aria-label="Active goals">
          <h2 className="text-lg font-semibold">Active</h2>
          <ul className="mt-4 grid gap-5 xl:grid-cols-2">
            {active.map((goal) => (
              <GoalCard
                key={goal.id}
                goal={goal}
                userId={userId}
                today={today}
                style={style}
                busy={busy}
                onSave={(payload) => saveGoal.mutateAsync(payload)}
                onEntry={(kind, payload) =>
                  recordEntry.mutateAsync({
                    kind,
                    payload,
                    name: goal.name,
                  })
                }
                onAchieve={async () => {
                  try {
                    await achieve.mutateAsync({ id: goal.id, name: goal.name })
                  } catch (error) {
                    return error instanceof Error
                      ? error.message
                      : 'Could not update the goal.'
                  }
                }}
                onArchive={async () => {
                  try {
                    await archive.mutateAsync({ id: goal.id, name: goal.name })
                  } catch (error) {
                    return error instanceof Error
                      ? error.message
                      : 'Could not archive the goal.'
                  }
                }}
              />
            ))}
          </ul>
        </section>
      )}

      {achieved.length > 0 && (
        <section aria-label="Achieved goals" className="mt-8">
          <h2 className="text-lg font-semibold">Achieved</h2>
          <ul className="mt-4 grid gap-5 xl:grid-cols-2">
            {achieved.map((goal) => (
              <GoalCard
                key={goal.id}
                goal={goal}
                userId={userId}
                today={today}
                style={style}
                busy={busy}
                onSave={(payload) => saveGoal.mutateAsync(payload)}
                onEntry={() => Promise.resolve()}
                onAchieve={() => Promise.resolve()}
                onArchive={async () => {
                  try {
                    await archive.mutateAsync({ id: goal.id, name: goal.name })
                  } catch (error) {
                    return error instanceof Error
                      ? error.message
                      : 'Could not archive the goal.'
                  }
                }}
              />
            ))}
          </ul>
        </section>
      )}

      <p role="status" className="sr-only">
        {flashMessage}
      </p>
    </>
  )
}

// The page passes the goal's NAME through the mutation so the flash can
// name it; the payload still carries the id for the server.

interface GoalCardProps {
  goal: GoalDto
  userId: string
  today: string
  style: ReturnType<typeof useDateFormat>
  busy: boolean
  onSave: (payload: GoalDialogPayload) => Promise<unknown>
  onEntry: (kind: GoalEntryKind, payload: GoalEntryPayload) => Promise<unknown>
  /** Return a user-facing error to keep the confirm dialog open. */
  onAchieve: () => Promise<void | string>
  onArchive: () => Promise<void | string>
}

function GoalCard({
  goal,
  userId,
  today,
  style,
  busy,
  onSave,
  onEntry,
  onAchieve,
  onArchive,
}: GoalCardProps) {
  const nameId = useId()
  const achieved = goal.status === 'achieved'
  const barValue = Math.max(goal.savedMinor, 0)
  const remaining = goal.targetMinor - goal.savedMinor
  // Round only the display ratio. A nearly funded goal must not read 100%.
  const percent =
    remaining > 0
      ? Math.min(99, Math.round((barValue / goal.targetMinor) * 100))
      : 100
  // AC11.1: the required monthly saving is the SERVER's figure — null when
  // there is no target date or it is today/past (no full month remains),
  // 0 once fully funded. The UI never recomputes it.
  const saving = goal.requiredMonthlySavingMinor
  const targetDatePassed = goal.targetDate !== null && goal.targetDate <= today

  return (
    <li className="min-w-0">
      <article
        aria-labelledby={nameId}
        data-status={goal.status}
        className="surface flex h-full flex-col gap-4 p-4 sm:p-5"
      >
        <header className="flex items-start gap-3">
          <span className="tile-icon">
            {achieved ? (
              <Trophy aria-hidden="true" className="size-5" />
            ) : (
              <Target aria-hidden="true" className="size-5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h3
              id={nameId}
              className="text-lg font-semibold tracking-tight wrap-anywhere"
            >
              {goal.name}
            </h3>
            <p className="text-sm text-base-content/75">
              {goal.entryCount} {goal.entryCount === 1 ? 'entry' : 'entries'}
            </p>
          </div>
          <div className="flex shrink-0 items-center">
            {!achieved && (
              <GoalDialog
                goal={goal}
                today={today}
                disabled={busy}
                onSave={onSave}
              />
            )}
            <GoalHistoryDialog userId={userId} goal={goal} />
            <ConfirmDialog
              trigger={
                <TooltipButton
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Archive ${goal.name}`}
                  aria-disabled={busy}
                  className="btn btn-ghost btn-square btn-sm"
                  tooltip="Archive goal"
                >
                  <Archive aria-hidden="true" className="size-4" />
                </TooltipButton>
              }
              title="Archive goal"
              body={`Archive “${goal.name}”? Archived goals leave the page — you can restore them from Trash. Its recorded entries are kept.`}
              confirmLabel="Archive goal"
              destructive
              onConfirm={onArchive}
            />
          </div>
        </header>
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-sm text-base-content/75 wrap-anywhere">
              Saved{' '}
              <Money
                value={formatMoney(goal.savedMinor, goal.currency)}
                className={`text-xl font-semibold tracking-tight ${goal.savedMinor < 0 ? 'text-error' : 'text-base-content'}`}
              />{' '}
              of <Money value={formatMoney(goal.targetMinor, goal.currency)} />
            </span>
            {achieved ? (
              <span className="badge badge-success badge-soft badge-sm">
                Achieved
              </span>
            ) : (
              <span className="text-sm font-semibold tabular-nums text-primary">
                {percent}%
              </span>
            )}
          </div>
          <progress
            className={`progress block h-2.5 ${achieved ? 'progress-success' : 'progress-primary'}`}
            value={barValue}
            max={goal.targetMinor}
            aria-label={`Progress saving for ${goal.name}`}
          />
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-base-content/75">
            <span>
              {goal.targetDate
                ? `Target date: ${formatDay(goal.targetDate, style)}`
                : 'No target date'}
            </span>
            {remaining > 0 && (
              <span className="wrap-anywhere">
                <Money value={formatMoney(remaining, goal.currency)} /> to go
              </span>
            )}
          </div>
        </div>
        <p className="rounded-xl bg-base-200/70 px-3 py-2.5 text-sm wrap-anywhere">
          {saving === null ? (
            <span className="text-base-content/70">
              Monthly saving:{' '}
              <span className="font-semibold text-base-content">—</span>{' '}
              {targetDatePassed
                ? '(the target date has passed)'
                : '(no target date set)'}
            </span>
          ) : saving === 0 ? (
            <span className="text-success">
              Fully funded — nothing left to save for this target.
            </span>
          ) : (
            <span className="text-base-content/70">
              Save{' '}
              <Money
                value={formatMoney(saving, goal.currency)}
                className="font-semibold text-base-content"
              />{' '}
              per month
              {goal.targetDate
                ? ` to finish by ${formatDay(goal.targetDate, style)}`
                : ''}
              .
            </span>
          )}
        </p>
        {!achieved && (
          <div className="card-actions-row">
            <GoalEntryDialog
              goal={{
                id: goal.id,
                name: goal.name,
                currency: goal.currency,
                savedMinor: goal.savedMinor,
              }}
              kind="add"
              today={today}
              onSave={(payload) => onEntry('add', payload)}
            />
            <GoalEntryDialog
              goal={{
                id: goal.id,
                name: goal.name,
                currency: goal.currency,
                savedMinor: goal.savedMinor,
              }}
              kind="withdraw"
              today={today}
              onSave={(payload) => onEntry('withdraw', payload)}
            />
            <ConfirmDialog
              trigger={
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Mark ${goal.name} achieved`}
                  aria-disabled={busy}
                  className="btn btn-ghost btn-sm text-success"
                >
                  Achieve
                </button>
              }
              title="Mark goal achieved"
              body={`Mark “${goal.name}” as achieved? This milestone is permanent — an achieved goal can no longer change.`}
              confirmLabel="Mark achieved"
              onConfirm={onAchieve}
            />
          </div>
        )}
      </article>
    </li>
  )
}
