import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'

interface ClientOnlyProps {
  children: ReactNode
  /** Rendered instead of the children until the client has mounted. */
  fallback?: ReactNode
}

/**
 * Renders children only after hydration. Recharts measures the DOM and reads
 * `window`, so chart markup must never exist during SSR (ADR-0011, plan Risk
 * 12): everything chart-shaped goes inside this boundary. A chart's visually
 * hidden text table stays OUTSIDE it — screen readers (and tests) should see
 * the text equivalent without JavaScript, and it carries no hydration risk.
 */
export function ClientOnly({ children, fallback }: ClientOnlyProps) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  return mounted ? <>{children}</> : (fallback ?? null)
}
