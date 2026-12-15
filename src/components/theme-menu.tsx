import { Check, Monitor, Moon, Sun } from 'lucide-react'

import { TooltipButton } from './tooltip-button'
import { usePopover } from '../hooks/use-popover'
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

const ICONS: Record<ThemePreference, LucideIcon> = {
  light: Sun,
  dark: Moon,
  system: Monitor,
}

/**
 * Compact theme dropdown: the trigger shows only the ACTIVE preference's
 * icon; opening it reveals the three choices (check on the current one).
 * Lives next to the brand name in the sidebar header and the mobile top bar,
 * so it must stay small — the panel anchors to the trigger and light-dismisses
 * (outside click / Escape).
 */
export function ThemeMenu() {
  const { preference, setTheme } = useTheme()
  const { open, toggle, close, ref } = usePopover()
  const SelectedIcon = ICONS[preference]

  return (
    <div ref={ref} className="relative">
      <TooltipButton
        type="button"
        className="btn btn-ghost btn-sm btn-square"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Theme: ${preference}. Change theme.`}
        tooltip="Change theme"
        onClick={toggle}
      >
        <SelectedIcon aria-hidden="true" className="size-4" />
      </TooltipButton>
      {open && (
        <div
          role="menu"
          aria-label="Theme"
          className="absolute top-full right-0 z-40 mt-1 w-40 rounded-box border border-base-300 bg-base-100 p-1 shadow-lg"
        >
          {OPTIONS.map(({ value, label, icon: Icon }) => {
            const active = preference === value
            return (
              <button
                key={value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className="flex w-full items-center gap-2 rounded-field px-3 py-2 text-sm hover:bg-base-200"
                onClick={() => {
                  setTheme(value)
                  close()
                }}
              >
                <Icon aria-hidden="true" className="size-4" />
                <span className="flex-1 text-left">{label}</span>
                {active && <Check aria-hidden="true" className="size-4" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
