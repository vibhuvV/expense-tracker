import {
  autoUpdate,
  flip,
  limitShift,
  offset,
  shift,
  useFloating,
} from '@floating-ui/react-dom'
import { CalendarDays } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { DayPicker } from 'react-day-picker'
// The library's layout stylesheet — the palette/sizing overrides in
// app.css build on it and do not replace it.
import 'react-day-picker/style.css'
import type { ReactNode } from 'react'

import { TooltipButton } from './tooltip-button'
import { formatDay } from './format'
import { useDateFormat } from '../hooks/use-date-format'

/**
 * The shared date field (owner brief, owner redesign #1/#2): a labelled
 * input that opens an ANCHORED POPOVER calendar — @floating-ui/react-dom
 * picks the placement (below if it fits, flipped above otherwise, shifted
 * to stay in the viewport); the styling follows shadcn/ui's date picker:
 * generous ~40 px day cells, chevron + month/year dropdown navigation,
 * hover states, a filled selected day, a subtle today accent and dimmed
 * disabled days (the rule dialog's end ≥ start constraint).
 *
 * The component boundary is STRICTLY ISO 'YYYY-MM-DD' strings in/out
 * (value, onChange, min/max); react-day-picker's `Date` objects never
 * escape — conversions here are component-wise only (`new Date(y, m-1, d)`
 * + setFullYear, per the rules in src/lib/dates.ts), never string parsing.
 * "Today" is the server-provided day passed in as `today` — the browser
 * never derives a calendar day (ADR-0006).
 *
 * The popover uses `position: fixed`: it stays a DOM child of the field
 * (so Escape/outside-click containment is one subtree) while fixed
 * positioning escapes the dialog body's overflow clipping, and
 * autoUpdate keeps it anchored when the dialog body scrolls. It closes on
 * Escape (captured so it never closes the host dialog instead) and on
 * outside pointer-down, and focus returns to the input.
 */

/** ISO 'YYYY-MM-DD' → a local-midnight Date, built component-wise. */
function isoToDate(iso: string): Date {
  const year = Number(iso.slice(0, 4))
  const month = Number(iso.slice(5, 7))
  const day = Number(iso.slice(8, 10))
  // The year-2000 template plus setFullYear keeps years < 100 literal.
  const local = new Date(2000, month - 1, day)
  local.setFullYear(year)
  return local
}

/** A Date picked inside the grid → ISO 'YYYY-MM-DD', from local parts. */
function dateToIso(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * shadcn/ui-style skin: the structural and palette styling lives entirely
 * in the scoped `.date-picker-popover` rules in app.css (they must beat
 * the library's defaults regardless of CSS order), so the component ships
 * no classNames map of its own.
 */

export interface DatePickerProps {
  /** The input's id — callers own their label htmlFor targets. */
  id: string
  /** Visible label content (mandatory: every input has a label). */
  label: ReactNode
  /** The selected day, ISO 'YYYY-MM-DD'. */
  value: string
  /** Receives the newly picked day as ISO. */
  onChange: (iso: string) => void
  /** The server-provided "today" (ADR-0006) — anchors the today accent. */
  today: string
  /** ISO inclusive lower bound; earlier days render disabled. */
  min?: string
  /** ISO inclusive upper bound; later days render disabled. */
  max?: string
  /** Linked to the caller's error/hint slots (aria-describedby). */
  describedBy?: string
  onBlur?: () => void
  disabled?: boolean
}

export function DatePicker({
  id,
  label,
  value,
  onChange,
  today,
  min,
  max,
  describedBy,
  onBlur,
  disabled,
}: DatePickerProps) {
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const style = useDateFormat()

  const { refs, floatingStyles } = useFloating({
    placement: 'bottom-start',
    strategy: 'fixed',
    middleware: [
      offset(6),
      flip(),
      shift({ padding: 8, limiter: limitShift() }),
    ],
    whileElementsMounted: autoUpdate,
  })

  useEffect(() => {
    if (!open) return
    // Capture phase: Escape must close THIS popover, never fall through to
    // the host dialog's native cancel (preventDefault stops the UA's
    // dialog-close default action).
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      inputRef.current?.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (
        !wrapRef.current?.contains(target) &&
        !refs.floating.current?.contains(target)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, refs.floating])

  const disabledMatchers = [
    ...(min ? [{ before: isoToDate(min) }] : []),
    ...(max ? [{ after: isoToDate(max) }] : []),
  ]

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <div ref={wrapRef} className="relative">
        <div ref={refs.setReference} className="relative">
          <input
            ref={inputRef}
            id={id}
            type="text"
            inputMode="none"
            // The grid is the input: the field shows the canonical ISO
            // value (also what tests and screen readers read) and never
            // accepts free typing — a mistyped day is a rejected
            // submission anyway.
            readOnly
            className="input w-full cursor-pointer pr-10 text-left tabular-nums"
            value={value}
            disabled={disabled}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            aria-describedby={describedBy}
            onBlur={onBlur}
            onPointerDown={(event) => {
              if (disabled) return
              // Toggle on press (combobox convention): snappier than click,
              // and immune to the click event being lost when a re-render
              // re-targets the node between press and release.
              event.preventDefault()
              setOpen((current) => !current)
              inputRef.current?.focus()
            }}
            onKeyDown={(event) => {
              if (disabled) return
              if (
                !open &&
                (event.key === 'Enter' ||
                  event.key === ' ' ||
                  event.key === 'ArrowDown')
              ) {
                event.preventDefault()
                setOpen(true)
              }
            }}
          />
          <CalendarDays
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-base-content/60"
          />
        </div>
        {open && (
          <div
            ref={refs.setFloating}
            id={panelId}
            role="dialog"
            aria-label={`Choose a date — ${label}`}
            style={floatingStyles}
            className="date-picker-popover z-50 w-80 max-w-[calc(100dvw-1rem)] rounded-box border border-base-300 bg-base-100 p-3 shadow-xl"
          >
            <DayPicker
              components={{
                PreviousMonthButton: TooltipButton,
                NextMonthButton: TooltipButton,
              }}
              mode="single"
              autoFocus
              animate={false}
              weekStartsOn={1}
              // Adjacent-month days render muted (owner spec) — the ISO
              // day-button labels keep every cell unambiguous regardless.
              captionLayout="dropdown"
              // ISO boundary: Dates stay inside the component.
              selected={value ? isoToDate(value) : undefined}
              today={isoToDate(today)}
              disabled={disabledMatchers}
              startMonth={min ? isoToDate(`${min.slice(0, 7)}-01`) : undefined}
              endMonth={
                max
                  ? isoToDate(`${max.slice(0, 7)}-01`)
                  : // With `captionLayout="dropdown"`, react-day-picker v10
                    // implicitly caps navigation at endOfYear(today) when no
                    // endMonth is passed — which would weld the month
                    // chevrons shut for the rest of the current year. That
                    // bites twice: bounded-from-below pickers (a goal's
                    // min=today, an end date ≥ start) and fully unbounded
                    // ones alike (a net-worth snapshot dated into the
                    // future). Give an explicit ten-year horizon instead;
                    // the schema's own validation stays the real limit.
                    isoToDate(`${String(Number(today.slice(0, 4)) + 10)}-12-01`)
              }
              defaultMonth={
                value ? isoToDate(`${value.slice(0, 7)}-01`) : undefined
              }
              labels={{
                // Deterministic, locale-independent day names: the ISO day
                // itself (also what the tests assert against), with an
                // explicit ", today" for the server-provided today.
                labelDayButton: (date, modifiers) =>
                  `${dateToIso(date)}${modifiers.today ? ', today' : ''}`,
              }}
              onSelect={(date) => {
                if (!date) return // Deselect is not a thing for a required day.
                onChange(dateToIso(date))
                setOpen(false)
                inputRef.current?.focus()
              }}
            />
          </div>
        )}
      </div>
      {/* Live preview in the user's display style (owner feature): the
          input shows the canonical ISO value, this line shows the text.
          An optional field sits empty until picked — no preview then. */}
      <p className="field-msg-fade min-h-5 text-sm text-base-content/60">
        {value === ''
          ? 'No date picked yet.'
          : `Preview: ${formatDay(value, style)}`}
      </p>
    </div>
  )
}
