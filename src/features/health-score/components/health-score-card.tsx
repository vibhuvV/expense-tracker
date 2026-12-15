import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import type { CSSProperties } from 'react'

import { formatMonthHeading } from '../../../components/format'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import type { HealthComponent, HealthScoreDto } from '../schema'
import { healthScoreQuery } from '../client/queries'
import { HEALTH_SCORE } from '../score'

/** Presentation per status (both themes): ring/progress colour + badge. */
const STATUS_STYLES: Record<
  HealthComponent['status'],
  { ring: string; bar: string; badge: string }
> = {
  ok: {
    ring: 'text-success',
    bar: 'progress-success',
    badge: 'badge-success',
  },
  neutral: {
    ring: 'text-warning',
    bar: 'progress-warning',
    badge: 'badge-warning',
  },
  low: {
    ring: 'text-error',
    bar: 'progress-error',
    badge: 'badge-error',
  },
}

/** Display-only: 2_000 bps → '20%' (integer constants, no float risk). */
function bpsPercent(bps: number): string {
  return `${bps / 100}%`
}

/**
 * "How this is calculated" — one short line per component, derived from
 * HEALTH_SCORE's weights and thresholds so the copy cannot drift from
 * score.ts's documented formula (AC16.3).
 */
const HOW_CALCULATED: readonly string[] = [
  `${HEALTH_SCORE.components.savingsRate.label} (${HEALTH_SCORE.components.savingsRate.maxPoints} pts) — savings rate over your last ${HEALTH_SCORE.windowMonths} complete months; ${bpsPercent(HEALTH_SCORE.components.savingsRate.fullBps)} or more earns the full points, ${bpsPercent(HEALTH_SCORE.components.savingsRate.zeroBps)} or less earns none, linear between.`,
  `${HEALTH_SCORE.components.budgetDiscipline.label} (${HEALTH_SCORE.components.budgetDiscipline.maxPoints} pts) — each on-track budget earns full credit, a warning half, an over budget none.`,
  `${HEALTH_SCORE.components.fixedCostBurden.label} (${HEALTH_SCORE.components.fixedCostBurden.maxPoints} pts) — fixed costs up to ${bpsPercent(HEALTH_SCORE.components.fixedCostBurden.fullBps)} of your average monthly income earn the full points, ${bpsPercent(HEALTH_SCORE.components.fixedCostBurden.zeroBps)} or more earn none.`,
  `${HEALTH_SCORE.components.subscriptionLoad.label} (${HEALTH_SCORE.components.subscriptionLoad.maxPoints} pts) — monthly-equivalent subscription cost up to ${bpsPercent(HEALTH_SCORE.components.subscriptionLoad.fullBps)} of your average monthly income earns the full points, ${bpsPercent(HEALTH_SCORE.components.subscriptionLoad.zeroBps)} or more earns none.`,
  `${HEALTH_SCORE.components.netWorthMomentum.label} (${HEALTH_SCORE.components.netWorthMomentum.maxPoints} pts) — the net-worth change over ${HEALTH_SCORE.netWorthLookbackMonths} months earns the full points at +${bpsPercent(Math.abs(HEALTH_SCORE.components.netWorthMomentum.fullBps))} or better and none at -${bpsPercent(Math.abs(HEALTH_SCORE.components.netWorthMomentum.zeroBps))} or worse.`,
]

/**
 * The ring's own status, with the same convention the scorer uses per
 * component: neutral while EVERY component lacks data (the new-user case
 * — exactly 50), otherwise ok at half or more, low below.
 */
function totalStatus(score: HealthScoreDto): HealthComponent['status'] {
  if (score.components.every((component) => component.neutral)) {
    return 'neutral'
  }
  return score.total >= 50 ? 'ok' : 'low'
}

/** One component row: an expandable disclosure per component (AC16.1). */
function ComponentRow({ component }: { component: HealthComponent }) {
  const style = STATUS_STYLES[component.status]
  const points = Math.round(component.points)
  return (
    <li>
      <details className="group">
        <summary className="cursor-pointer list-none py-2.5 [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-sm font-medium">
                  {component.label}
                </span>
                <span className="shrink-0 text-xs text-base-content/60 tabular-nums">
                  {points} / {component.maxPoints}
                </span>
              </span>
              <progress
                className={`progress mt-1 h-1.5 w-full ${style.bar}`}
                value={component.points}
                max={component.maxPoints}
                aria-label={`${component.label}: ${points} of ${component.maxPoints} points`}
              />
            </span>
            {component.neutral && (
              <span className={`badge badge-outline badge-sm ${style.badge}`}>
                Needs data
              </span>
            )}
            <ChevronDown
              aria-hidden="true"
              className="size-4 shrink-0 text-base-content/40 transition-transform group-open:rotate-180"
            />
          </span>
          {/* AC16.2: a neutral row explains itself WITHOUT expanding. */}
          {component.neutral && (
            <span className="mt-1 block pr-7 text-xs leading-5 text-base-content/60">
              {component.reason}
            </span>
          )}
        </summary>
        <div className="pb-3 pr-7">
          {!component.neutral && (
            <p className="text-xs leading-5 text-base-content/70">
              {component.reason}
            </p>
          )}
          {component.inputs.length > 0 && (
            <dl className={`space-y-1 ${component.neutral ? 'mt-0' : 'mt-2'}`}>
              {component.inputs.map((row) => (
                <div
                  key={row.label}
                  className="flex items-baseline justify-between gap-3"
                >
                  <dt className="min-w-0 text-xs text-base-content/60">
                    {row.label}
                  </dt>
                  <dd className="shrink-0 text-xs font-medium tabular-nums">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </details>
    </li>
  )
}

/**
 * The financial health score card (task 8.4, AC16.1–AC16.2): a
 * radial-progress ring for the 0–100 total, the five published components
 * as compact expandable rows (points, a thin bar, the display-ready
 * inputs, and — for neutral rows — the visible "why" and a Needs-data
 * badge), plus a collapsible "How this is calculated". There is no empty
 * state: the server always scores all five components, so a low-data new
 * user sees the neutral-50 ring with every component explained.
 */
export function HealthScoreCard({ userId }: { userId: string }) {
  const query = useQuery(healthScoreQuery(userId))
  const score = query.data

  return (
    <section
      aria-label="Financial health"
      className="rounded-box border border-base-300 p-4"
    >
      <h3 className="text-sm font-semibold">Financial health</h3>

      {query.isPending && (
        <div role="status" className="mt-3 space-y-3">
          <span className="sr-only">Loading the health score…</span>
          <div className="flex items-center gap-4">
            <LoadingSkeleton className="size-20 rounded-full" />
            <div className="flex-1 space-y-2">
              <LoadingSkeleton className="h-3 w-1/2" />
              <LoadingSkeleton className="h-3 w-1/3" />
            </div>
          </div>
          <LoadingSkeleton className="h-4 w-full" />
          <LoadingSkeleton className="h-4 w-full" />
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

      {score && (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <div
              role="img"
              aria-label={`Financial health score ${Math.round(score.total)} of 100`}
              className={`radial-progress shrink-0 ${STATUS_STYLES[totalStatus(score)].ring}`}
              style={
                {
                  '--value': Math.round(score.total),
                  '--size': '6rem',
                  '--thickness': '0.45rem',
                } as CSSProperties
              }
            >
              <div className="flex flex-col items-center leading-tight">
                <span className="text-2xl font-semibold tabular-nums text-base-content">
                  {Math.round(score.total)}
                </span>
                <span className="text-[0.65rem] text-base-content/60">
                  of 100
                </span>
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">
                Score for {formatMonthHeading(score.month)}
              </p>
              {score.components.some((component) => component.neutral) && (
                <p className="mt-1 text-xs leading-5 text-base-content/60">
                  Components marked “Needs data” are missing inputs — they score
                  half their points until the data exists.
                </p>
              )}
            </div>
          </div>

          <ul className="mt-2 divide-y divide-base-300">
            {score.components.map((component) => (
              <ComponentRow key={component.id} component={component} />
            ))}
          </ul>

          <details className="mt-2">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-base-content/60 transition-colors hover:text-base-content [&::-webkit-details-marker]:hidden">
              How this is calculated
              <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
            </summary>
            <ul className="mt-2 space-y-1.5 text-xs leading-5 text-base-content/70">
              {HOW_CALCULATED.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  )
}
