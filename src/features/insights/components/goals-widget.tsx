import { useQuery } from '@tanstack/react-query'
import { Target } from 'lucide-react'
import { useId } from 'react'

import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import { formatMoney } from '../../../lib/money'
import { goalsQuery } from '../../goals/client/queries'

/**
 * AC11 dashboard widget: the active goals with mini progress (the same
 * cached read model the goals page uses; the server's own today drives
 * the figures). Hidden entirely when the user has no goals at all; the
 * destination for "see all" is supplied by the route (features stay
 * router-free).
 */
export function GoalsWidget({
  userId,
  onSeeAll,
}: {
  userId: string
  onSeeAll: () => void
}) {
  const id = useId()
  const query = useQuery(goalsQuery(userId))
  const goals = query.data ?? []
  const active = goals.filter((goal) => goal.status === 'active').slice(0, 3)

  // No goals at all → no widget (the goals page owns the invite).
  if (query.isSuccess && goals.length === 0) return null

  return (
    <section aria-label="Savings goals" className="dashboard-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Savings goals</h3>
        <button
          type="button"
          className="btn btn-ghost btn-xs gap-1 text-primary"
          onClick={onSeeAll}
        >
          <Target aria-hidden="true" className="size-3.5" />
          See all goals
        </button>
      </div>

      {query.isPending && (
        <div role="status" className="mt-3">
          <span className="sr-only">Loading goals…</span>
          <LoadingSkeleton className="h-4 w-2/3" />
          <LoadingSkeleton className="mt-2 h-4 w-1/2" />
        </div>
      )}
      {query.isError && (
        <div className="mt-3 alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">{query.error.message}</p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </div>
      )}

      {query.isSuccess && active.length === 0 && (
        <p className="mt-3 text-sm text-base-content/60">
          No active goals right now — every goal is achieved or archived.
        </p>
      )}

      {active.length > 0 && (
        <ul className="mt-1 divide-y divide-base-300">
          {active.map((goal) => (
            <li key={goal.id} className="flex items-center gap-3 py-2.5">
              <Target
                aria-hidden="true"
                className="size-4 shrink-0 text-base-content/50"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-sm font-medium">
                    {goal.name}
                  </span>
                  <span className="shrink-0 text-xs text-base-content/60 tabular-nums">
                    <Money
                      value={formatMoney(goal.savedMinor, goal.currency)}
                      className={
                        goal.savedMinor < 0 ? 'text-error' : 'text-base-content'
                      }
                    />{' '}
                    /{' '}
                    <Money
                      value={formatMoney(goal.targetMinor, goal.currency)}
                    />
                  </span>
                </div>
                {/* Integer minor units in, browser-computed fill out —
                    negative saved clamps to an empty bar. */}
                <progress
                  id={`${id}-${goal.id}`}
                  className="progress progress-primary mt-1 h-1"
                  value={Math.max(goal.savedMinor, 0)}
                  max={goal.targetMinor}
                  aria-label={`Progress for ${goal.name}`}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
