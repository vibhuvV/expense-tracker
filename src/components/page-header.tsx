import type { ReactNode } from 'react'

interface PageHeaderProps {
  title: string
  description?: string
  /** Buttons or controls aligned with the title (wraps below it on narrow screens). */
  actions?: ReactNode
}

/** Title block every page starts with. */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="mb-6 flex flex-col gap-3 sm:mb-8 lg:flex-row lg:items-center lg:justify-between">
      <div className="space-y-1">
        <h1 className="font-display text-3xl md:text-4xl tracking-tight">
          {title}
        </h1>
        {description ? (
          <p className="text-sm text-base-content/70">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  )
}
