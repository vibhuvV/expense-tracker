import { useEffect, useState } from 'react'

/**
 * Chart colours for Recharts, resolved from the daisyUI palette variables
 * (ADR-0011: "colours bound to daisyUI CSS variables"). SVG presentation
 * attributes cannot carry `var()` reliably, so the hook reads the computed
 * values instead — still the theme's own variables, so light and dark are
 * both correct and a live theme switch re-renders the charts (daisyUI swaps
 * themes by setting `data-theme` on <html>, which the observer follows).
 *
 * Runs only on the client (charts live inside the ClientOnly boundary); the
 * neutral fallback covers the first paint before the effect has read them.
 */
export interface ChartThemeColors {
  /** Axis tick and legend text (base-content). */
  text: string
  /** Grid lines and axis lines (base-300). */
  grid: string
  /** Savings / current-period accent (primary). */
  primary: string
  /** The quieter series colour (secondary). */
  secondary: string
  /** Fixed-cost slice (accent). */
  accent: string
  /** Income (success). */
  success: string
  /** Expenses (error). */
  error: string
}

const CHART_VARIABLES: Record<keyof ChartThemeColors, string> = {
  text: '--color-base-content',
  grid: '--color-base-300',
  primary: '--color-primary',
  secondary: '--color-secondary',
  accent: '--color-accent',
  success: '--color-success',
  error: '--color-error',
}

const FALLBACK: ChartThemeColors = {
  text: '#666666',
  grid: '#dddddd',
  primary: '#573989',
  secondary: '#63576b',
  accent: '#4c7c6a',
  success: '#2f855a',
  error: '#c0392b',
}

function readChartTheme(): ChartThemeColors {
  const styles = getComputedStyle(document.documentElement)
  const resolved = {} as ChartThemeColors
  for (const [key, variable] of Object.entries(CHART_VARIABLES) as Array<
    [keyof ChartThemeColors, string]
  >) {
    const value = styles.getPropertyValue(variable).trim()
    resolved[key] = value || FALLBACK[key]
  }
  return resolved
}

/** Resolved daisyUI colours for the dashboard charts (theme-reactive). */
export function useChartTheme(): ChartThemeColors {
  const [colors, setColors] = useState<ChartThemeColors>(FALLBACK)
  useEffect(() => {
    const update = () => setColors(readChartTheme())
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => observer.disconnect()
  }, [])
  return colors
}
