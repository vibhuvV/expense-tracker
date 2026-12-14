import {
  ChevronDown,
  Info,
  OctagonAlert,
  TriangleAlert,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import type { InsightCard as InsightCardDto, InsightSeverity } from '../schema'

/**
 * Per-severity presentation (both themes): a semantic border + tint from the
 * daisyUI status colours and an icon that is decorative — the severity is
 * always also in the text ("Warning:" prefix is announced via the badge).
 */
const SEVERITY_STYLES: Record<
  InsightSeverity,
  { icon: LucideIcon; card: string; iconClass: string; badge: string }
> = {
  info: {
    icon: Info,
    card: 'border-info/40 bg-info/5',
    iconClass: 'text-info',
    badge: 'badge-info badge-outline',
  },
  warning: {
    icon: TriangleAlert,
    card: 'border-warning/50 bg-warning/10',
    iconClass: 'text-warning',
    badge: 'badge-warning badge-outline',
  },
  critical: {
    icon: OctagonAlert,
    card: 'border-error/50 bg-error/10',
    iconClass: 'text-error',
    badge: 'badge-error badge-outline',
  },
}

interface InsightCardProps {
  card: InsightCardDto
}

/**
 * One insight card (AC7.5): plain-language title + body, a link into a
 * pre-filtered transactions list, and "Why am I seeing this?" — the rule's
 * `reason` folded away in a native <details> so it is one click (or one
 * keyboard press) away but never in the way.
 */
export function InsightCard({ card }: InsightCardProps) {
  const severity = SEVERITY_STYLES[card.severity]
  const Icon = severity.icon
  return (
    <article
      data-severity={card.severity}
      className={`rounded-box border px-4 py-3 ${severity.card}`}
    >
      <div className="flex items-start gap-3">
        <Icon
          aria-hidden="true"
          className={`mt-0.5 size-4 shrink-0 ${severity.iconClass}`}
        />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{card.title}</h3>
          <p className="mt-1 text-sm text-base-content/80">{card.body}</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
            <a href={card.link} className="btn btn-outline btn-xs">
              View transactions
            </a>
            <details className="min-w-0">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-base-content/60 transition-colors hover:text-base-content [&::-webkit-details-marker]:hidden">
                Why am I seeing this?
                <ChevronDown
                  aria-hidden="true"
                  className="size-3 shrink-0"
                />
              </summary>
              <p className="mt-1.5 text-xs leading-5 text-base-content/70">
                {card.reason}
              </p>
            </details>
            <span
              className={`badge badge-sm capitalize ${severity.badge}`}
            >
              {card.severity}
            </span>
          </div>
        </div>
      </div>
    </article>
  )
}
