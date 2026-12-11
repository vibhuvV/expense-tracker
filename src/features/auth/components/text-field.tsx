/**
 * One labelled input, used by every auth form: a visible label is mandatory
 * (project convention), errors are announced via role="alert" + aria-invalid,
 * and the hint sits in aria-describedby so screen readers get it too.
 */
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
}: TextFieldProps) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ')

  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        className="input w-full"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onBlur={onBlur}
        autoComplete={autoComplete}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
      />
      {hint && !error && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-base-content/60">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-error">
          {error}
        </p>
      )}
    </div>
  )
}
