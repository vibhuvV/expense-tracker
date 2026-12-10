import { useCallback, useEffect, useState } from 'react'

export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'expense-tracker-theme'

const PREFERS_DARK_QUERY = '(prefers-color-scheme: dark)'

const THEME_PREFERENCES: readonly ThemePreference[] = [
  'light',
  'dark',
  'system',
]

export function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_PREFERENCES.includes(value as ThemePreference)
}

export function resolveTheme(
  preference: ThemePreference,
  prefersDark: boolean,
): ResolvedTheme {
  if (preference === 'system') return prefersDark ? 'dark' : 'light'
  return preference
}

/** daisyUI theme names (src/styles/app.css) for each resolved theme. */
export const THEME_NAMES: Record<ResolvedTheme, string> = {
  light: 'expense-light',
  dark: 'expense-dark',
}

/** Puts the resolved theme on <html> as `data-theme` (plus `color-scheme` for
 * form controls and scrollbars). The inline head script in `__root.tsx` runs the
 * same logic before first paint — keep the two in sync. */
function applyTheme(preference: ThemePreference): void {
  const prefersDark = window.matchMedia(PREFERS_DARK_QUERY).matches
  const resolved = resolveTheme(preference, prefersDark)
  document.documentElement.setAttribute('data-theme', THEME_NAMES[resolved])
  document.documentElement.style.colorScheme = resolved
}

function readStoredPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    return isThemePreference(stored) ? stored : 'system'
  } catch {
    return 'system'
  }
}

/**
 * Light / dark / system theme state. The persisted choice is already reflected on
 * <html> by the inline head script; this hook only keeps the *control* in sync, so
 * the stored value is read after hydration (never during SSR render) to avoid
 * markup mismatches. When the preference is `system`, the resolved theme follows
 * `prefers-color-scheme` changes live.
 */
export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>('system')

  useEffect(() => {
    setPreference(readStoredPreference())
  }, [])

  useEffect(() => {
    if (preference !== 'system') return
    const media = window.matchMedia(PREFERS_DARK_QUERY)
    const onChange = () => applyTheme('system')
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [preference])

  const setTheme = useCallback((next: ThemePreference) => {
    setPreference(next)
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next)
    } catch {
      // Storage unavailable (private mode, disabled): the choice still applies for this visit.
    }
    applyTheme(next)
  }, [])

  return { preference, setTheme }
}
