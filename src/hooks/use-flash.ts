import { useEffect, useRef, useState } from 'react'

/**
 * A polite confirmation message that clears itself, for save / delete /
 * restore feedback (AC4.4). Rendered into an aria-live region by the caller.
 */
export function useFlash(timeoutMs = 4000) {
  const [message, setMessage] = useState<string>()
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const flash = (next: string) => {
    setMessage(next)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setMessage(undefined), timeoutMs)
  }
  return [message, flash] as const
}
