import { ChevronLeft, ChevronRight } from 'lucide-react'

import { TooltipButton } from './tooltip-button'
import { formatMonthHeading } from './format'
import { addMonths } from '../lib/dates'

interface MonthNavProps {
  /** The month being viewed, 'YYYY-MM'. */
  month: string
  /** The anchor month ("today") the Today button returns to. */
  currentMonth: string
  onChange: (month: string) => void
}

/**
 * Prev / next / Today month navigation. The state lives in the URL
 * (?month=YYYY-MM, AC3.8); this component is purely presentational.
 */
export function MonthNav({ month, currentMonth, onChange }: MonthNavProps) {
  const previous = addMonths(`${month}-01`, -1).slice(0, 7)
  const next = addMonths(`${month}-01`, 1).slice(0, 7)
  return (
    <nav
      aria-label="Month"
      className="flex max-w-full items-center rounded-box border border-base-300/70 bg-base-100 p-1 shadow-xs"
    >
      <TooltipButton
        type="button"
        className="btn btn-square btn-sm btn-ghost"
        aria-label={`Previous month, ${formatMonthHeading(previous)}`}
        onClick={() => onChange(previous)}
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
      </TooltipButton>
      <h2 className="w-36 min-w-0 text-center text-sm font-semibold tabular-nums">
        {formatMonthHeading(month)}
      </h2>
      <TooltipButton
        type="button"
        className="btn btn-square btn-sm btn-ghost"
        aria-label={`Next month, ${formatMonthHeading(next)}`}
        onClick={() => onChange(next)}
      >
        <ChevronRight aria-hidden="true" className="size-4" />
      </TooltipButton>
      <button
        type="button"
        className="btn btn-ghost btn-sm text-primary disabled:bg-transparent disabled:text-base-content/60"
        aria-label={`Back to the current month, ${formatMonthHeading(currentMonth)}`}
        disabled={month === currentMonth}
        onClick={() => onChange(currentMonth)}
      >
        Today
      </button>
    </nav>
  )
}
