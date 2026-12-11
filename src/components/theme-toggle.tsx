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

/**
 * Three-way theme switch (light / dark / system). Icon-only buttons in an
 * even grid: visible text labels overflow the 240 px sidebar footer, and the
 * accessible name (aria-label) plus the title tooltip carry the meaning. The
 * visual theme itself lives on <html data-theme>; this only records the
 * choice.
 */
export function ThemeToggle() {
  const { preference, setTheme } = useTheme()

  return (
    <div
      className="grid w-full grid-cols-3 gap-1"
      role="group"
      aria-label="Theme"
    >
      {OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = preference === value
        return (
          <button
            key={value}
            type="button"
            onClick={() => setTheme(value)}
            aria-pressed={active}
            aria-label={`${label} theme`}
            title={`${label} theme`}
            className={`btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}`}
          >
            <Icon aria-hidden="true" className="size-4" />
          </button>
        )
      })}
    </div>
  )
}
