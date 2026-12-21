import type { BudgetStatus } from '../schema'

/**
 * Per-status presentation (AC8.2, both themes), shared by the budgets page
 * and the dashboard's budget strip: a semantic badge + row tint from the
 * daisyUI status colours and a matching progress bar colour. The status
 * comes from the server's DTO — the UI never recomputes thresholds.
 *
 * `at_limit` is exactly 100 % used: paid to the limit, not an overrun, so
 * it is informational (blue) with no row tint — unlike an overrun (red).
 */
export const BUDGET_STATUS_STYLES: Record<
  BudgetStatus,
  { label: string; badge: string; bar: string; row: string }
> = {
  ok: {
    label: 'OK',
    badge: 'badge-success badge-outline',
    bar: 'progress-success',
    row: '',
  },
  warning: {
    label: 'Warning',
    badge: 'badge-warning badge-outline',
    bar: 'progress-warning',
    row: 'border-warning/50 bg-warning/10',
  },
  at_limit: {
    label: 'At limit',
    badge: 'badge-info badge-outline',
    bar: 'progress-info',
    row: '',
  },
  over: {
    label: 'Over',
    badge: 'badge-error badge-outline',
    bar: 'progress-error',
    row: 'border-error/50 bg-error/10',
  },
}
