import { Monitor, Moon, Sun } from 'lucide-react'

import { useTheme } from '../hooks/use-theme'
import type { ThemePreference } from '../hooks/use-theme'
import type { LucideIcon } from 'lucide-react'

const OPTIONS: ReadonlyArray<{
  value: ThemePreference
  label: string
  icon: LucideIcon
}> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
]

/** Three-way theme switch (light / dark / system) as a segmented control.
 * The visual theme itself lives on <html data-theme>; this only records the choice. */
export function ThemeToggle() {
  const { preference, setTheme } = useTheme()

  return (
    <div className="join" role="group" aria-label="Theme">
      {OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = preference === value
        return (
          <button
            key={value}
            type="button"
            onClick={() => setTheme(value)}
            aria-pressed={active}
            title={label}
            className={`btn btn-sm join-item ${active ? 'btn-primary' : 'btn-ghost'}`}
          >
            <Icon aria-hidden="true" className="size-4" />
            <span className="text-xs">{label}</span>
          </button>
        )
      })}
    </div>
  )
}
