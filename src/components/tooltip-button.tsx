import {
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
} from '@floating-ui/react-dom'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'

function Tip({
  anchor,
  id,
  text,
  onEnter,
  onLeave,
}: {
  anchor: HTMLButtonElement
  id: string
  text: string
  onEnter: () => void
  onLeave: () => void
}) {
  const { refs, floatingStyles, isPositioned } = useFloating({
    elements: { reference: anchor },
    placement: 'top',
    strategy: 'fixed',
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  })

  // The native top layer keeps hints above dialogs and outside clipped cards.
  useLayoutEffect(() => {
    refs.floating.current?.showPopover()
  }, [refs.floating])

  return (
    <span
      id={id}
      role="tooltip"
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      popover="manual"
      ref={refs.setFloating}
      style={{
        ...floatingStyles,
        visibility: isPositioned ? 'visible' : 'hidden',
      }}
      className="inset-auto m-0 max-w-[min(18rem,calc(100vw-1rem))] rounded-lg border-0 bg-base-content px-3 py-1.5 text-center text-xs font-medium wrap-anywhere text-base-100 shadow-lg"
    >
      {text}
    </span>
  )
}

type TooltipButtonProps = ComponentProps<'button'> & { tooltip?: string }

/** Use the existing accessible name by default. Extra help is announced only
 * when it differs from the name and there's no existing description. */
export function TooltipButton({ tooltip, ...props }: TooltipButtonProps) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const text = tooltip ?? props['aria-label']
  const dismiss = () => {
    window.clearTimeout(timer.current)
    setAnchor(null)
  }

  const cancelTimer = () => window.clearTimeout(timer.current)
  useEffect(() => cancelTimer, [])

  useEffect(() => {
    if (!anchor) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [anchor])

  return (
    <>
      <button
        {...props}
        aria-describedby={
          props['aria-describedby'] ??
          (anchor && text && text !== props['aria-label'] ? id : undefined)
        }
        onPointerEnter={(event) => {
          props.onPointerEnter?.(event)
          if (!text || event.pointerType === 'touch') return
          const target = event.currentTarget
          cancelTimer()
          timer.current = window.setTimeout(() => setAnchor(target), 350)
        }}
        onPointerLeave={(event) => {
          cancelTimer()
          // Allow the pointer to cross the small gap and hover the hint.
          if (anchor) timer.current = window.setTimeout(dismiss, 150)
          props.onPointerLeave?.(event)
        }}
        onFocus={(event) => {
          if (text && event.currentTarget.matches(':focus-visible'))
            setAnchor(event.currentTarget)
          props.onFocus?.(event)
        }}
        onBlur={(event) => {
          dismiss()
          props.onBlur?.(event)
        }}
        onClick={(event) => {
          dismiss()
          props.onClick?.(event)
        }}
      />
      {anchor && text && (
        <Tip
          anchor={anchor}
          text={text}
          id={id}
          onEnter={cancelTimer}
          onLeave={dismiss}
        />
      )}
    </>
  )
}
