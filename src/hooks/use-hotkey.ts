import { useEffect, useRef } from 'react'

/**
 * Global single-key shortcut (quick-add's `n`, AC4.1). Ignores keystrokes
 * typed into any editable target — input, textarea, select or a
 * contentEditable — plus modifier chords and key auto-repeat, so the key
 * only ever fires from "reading" focus.
 */
export function useHotkey(key: string, onTrigger: () => void, enabled = true) {
  // The listener is bound once per key; the ref keeps the latest callback
  // without re-binding (a stale closure would re-open a stale dialog state).
  const handler = useRef(onTrigger)
  useEffect(() => {
    handler.current = onTrigger
  })
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.repeat ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return
      }
      if (event.key !== key) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select'))
      ) {
        return
      }
      event.preventDefault()
      handler.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [key, enabled])
}
