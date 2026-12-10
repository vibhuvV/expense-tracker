import type { ComponentProps } from 'react'

/**
 * Presentational money text — the visual contract for every amount in the app.
 *
 * CONTRACT: `value` must already be a formatted currency string, i.e. the output of
 * `formatMoney()` from `src/lib/money.ts` (integer minor units in, Indian-grouped
 * string out — ADR-0005). This component never formats, parses, rounds or does any
 * math on amounts: no `toFixed`, no `Intl`, no float arithmetic. `src/lib/money.ts`
 * does not exist yet, so until it does, callers pass literal formatted strings
 * (tests, placeholders).
 *
 * `tabular-nums` keeps digits monospaced so lists of amounts align in both themes.
 */
export function Money({
  value,
  className,
  ...rest
}: ComponentProps<'span'> & { value: string }) {
  const classes = ['tabular-nums', className].filter(Boolean).join(' ')
  return (
    <span className={classes} {...rest}>
      {value}
    </span>
  )
}
