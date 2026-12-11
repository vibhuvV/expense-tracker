/**
 * The shared "badge + heading + message + action" pattern behind every auth
 * success/failure state: e-mail verification, reset-link outcomes and closed
 * sign-ups. The tone picks a tinted ring badge and default icon; `icon`
 * overrides the default when a state needs different imagery. `title` renders
 * as the page's h1, so routes keep their accessible page name.
 */
import { CircleCheck, CircleX, MailCheck, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { AuthTitle } from './auth-card'

export type StatusTone = 'success' | 'error' | 'info'

const TONES: Record<StatusTone, { badge: string; icon: LucideIcon }> = {
  success: {
    badge: 'bg-success/10 text-success ring-success/25',
    icon: CircleCheck,
  },
  error: {
    badge: 'bg-error/10 text-error ring-error/25',
    icon: CircleX,
  },
  info: {
    badge: 'bg-primary/10 text-primary ring-primary/25',
    icon: MailCheck,
  },
}

interface StatusHeroProps {
  tone: StatusTone
  /** Exact heading text — e2e tests match on these. */
  title: string
  children: ReactNode
  /** Primary call-to-action under the message, if the state offers one. */
  action?: ReactNode
  /** Overrides the tone's default icon. */
  icon?: LucideIcon
}

export function StatusHero({
  tone,
  title,
  children,
  action,
  icon,
}: StatusHeroProps) {
  const { badge, icon: toneIcon } = TONES[tone]
  const Icon = icon ?? toneIcon

  return (
    <div className="flex flex-col items-center gap-4 py-2 text-center">
      <span
        className={`auth-pop grid size-14 place-items-center rounded-full ring-4 ${badge}`}
      >
        <Icon aria-hidden="true" className="size-7" />
      </span>
      <AuthTitle>{title}</AuthTitle>
      <div className="text-sm leading-relaxed text-base-content/70">
        {children}
      </div>
      {action}
    </div>
  )
}
