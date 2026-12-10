import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

interface EmptyStateProps {
  icon: LucideIcon
  title: string
  body: string
  /** Optional call to action, e.g. a "Add" button that opens a dialog. */
  action?: ReactNode
}

/** Calm placeholder for lists and summaries with nothing to show yet. */
export function EmptyState({
  icon: Icon,
  title,
  body,
  action,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-box border border-base-300 bg-base-200/40 px-6 py-12 text-center">
      <span className="mb-1 grid size-12 place-items-center rounded-full bg-base-200 text-base-content/60">
        <Icon aria-hidden="true" className="size-6" />
      </span>
      <h2 className="text-lg font-medium">{title}</h2>
      <p className="max-w-sm text-sm text-base-content/70">{body}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  )
}
