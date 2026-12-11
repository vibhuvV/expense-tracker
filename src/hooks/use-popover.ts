import { useEffect, useRef, useState } from 'react'

/**
 * Small open/close state for anchored popover panels (theme menu, account
 * menu). Closes on outside pointer-down and on Escape, and keeps a ref to
 * the wrapper element so callers can position the panel absolutely inside
 * it. Non-modal by design: no focus trap, no backdrop — a menu next to its
 * trigger.
 */
export function usePopover() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const toggle = () => setOpen((value) => !value)
  const close = () => setOpen(false)

  return { open, toggle, close, ref }
}
