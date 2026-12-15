/**
 * One labelled input, used by every auth form: a visible label is mandatory
 * (project convention), errors are announced via role="alert" + aria-invalid,
 * and the hint sits in aria-describedby so screen readers get it too.
 *
 * Presentation: an optional decorative leading icon (the label remains the
 * sole accessible name), a soft focus ring, and — for password fields — a
 * show/hide toggle that flips the input type and reports its state via
 * aria-pressed.
 */
import { Eye, EyeOff, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import { TooltipButton } from '../../../components/tooltip-button'

interface TextFieldProps {
  id: string
  label: string
  value: string
  onValueChange: (value: string) => void
  onBlur?: () => void
  error?: string
  hint?: string
  type?: 'email' | 'password' | 'text'
  autoComplete?: string
  icon?: LucideIcon
}

export function TextField({
  id,
  label,
  value,
  onValueChange,
  onBlur,
  error,
  hint,
  type = 'text',
  autoComplete,
  icon,
}: TextFieldProps) {
  const isPassword = type === 'password'
  const [revealed, setRevealed] = useState(false)
  const Icon = icon

  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ')

  return (
    <div>
      <label
        className="label pb-1.5 text-sm font-medium text-base-content/85"
        htmlFor={id}
      >
        {label}
      </label>
      <div className="relative">
        {Icon && (
          <Icon
            aria-hidden="true"
            className="pointer-events-none absolute z-10 top-1/2 left-3.5 size-4 -translate-y-1/2 text-base-content/40"
          />
        )}
        <input
          id={id}
          type={isPassword && revealed ? 'text' : type}
          className={`input h-12 w-full rounded-xl border bg-base-200/40 transition-colors duration-150 placeholder:text-base-content/35 focus:outline-none ${
            Icon ? 'pl-10' : ''
          } ${isPassword ? 'pr-11' : ''} ${
            error
              ? 'border-error/60 focus:border-error focus:ring-[3px] focus:ring-error/15'
              : 'border-base-300/80 focus:border-primary focus:ring-[3px] focus:ring-primary/20'
          }`}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onBlur={onBlur}
          autoComplete={autoComplete}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
        />
        {isPassword && (
          <TooltipButton
            type="button"
            className="btn btn-ghost btn-sm btn-circle absolute top-1/2 right-1.5 -translate-y-1/2 text-base-content/50 hover:text-base-content"
            aria-label={revealed ? 'Hide password' : 'Show password'}
            aria-pressed={revealed}
            onClick={() => {
              setRevealed((current) => !current)
            }}
          >
            {revealed ? (
              <EyeOff aria-hidden="true" className="size-4" />
            ) : (
              <Eye aria-hidden="true" className="size-4" />
            )}
          </TooltipButton>
        )}
      </div>
      {/* The message slot always reserves one line, so a hint or validation
          error appearing never shifts the fields below it. `key` restarts
          the fade when hint and error swap places. */}
      <div aria-live="polite" className="mt-1 h-5 overflow-hidden">
        {hint && !error && (
          <p
            key="hint"
            id={`${id}-hint`}
            className="field-msg-fade text-xs leading-5 text-base-content/60"
          >
            {hint}
          </p>
        )}
        {error && (
          <p
            key="error"
            id={`${id}-error`}
            role="alert"
            className="field-msg-fade text-sm leading-5 text-error"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
