import { Tag } from 'lucide-react'

import { getCategoryIcon } from '../client/appearance'

/** Keep pale colors legible on light surfaces and dark colors visible at night. */
export function CategorySymbol({
  icon,
  color,
}: {
  icon: string
  color: string
}) {
  const appearance = getCategoryIcon(icon)
  const Icon = appearance?.Icon ?? Tag
  return (
    <span
      className="grid size-10 shrink-0 place-items-center rounded-xl"
      style={{
        backgroundColor: `${color}24`,
        color: `color-mix(in srgb, ${color} 55%, var(--color-base-content))`,
      }}
    >
      <Icon aria-hidden="true" className="size-5" />
      <span className="sr-only">
        Icon: {appearance?.label ?? icon}, color: {color}
      </span>
    </span>
  )
}
