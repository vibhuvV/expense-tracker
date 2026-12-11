import { useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'

interface ConfirmDialogProps {
  /** Any focusable element (typically a button). Clicking it opens the dialog. */
  trigger: ReactNode
  title: string
  body: string
  confirmLabel?: string
  cancelLabel?: string
  /** Styles the confirm action as destructive (error colour). */
  destructive?: boolean
  /** Return a user-facing error to keep the dialog open. */
  onConfirm: () => void | string | Promise<void | string>
  /** Called after a successful confirmation. Choose a new focus target if the trigger is removed. */
  onConfirmed?: (dialogWasOpen: boolean) => void
}

const FOCUSABLE =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/**
 * Confirmation modal built on the native <dialog> element (daisyUI `modal`), so the
 * browser provides the focus trap and Escape-to-close. On close — Escape, backdrop
 * or cancel — focus returns to the trigger. `destructive` renders the confirm button
 * in the theme's error colour.
 */
export function ConfirmDialog({
  trigger,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
  onConfirmed,
}: ConfirmDialogProps) {
  const id = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<string>()
  const confirmed = useRef(false)

  const close = () => dialogRef.current?.close()

  const returnFocusToTrigger = () => {
    if (confirmed.current && onConfirmed) return
    const focusable = wrapperRef.current?.querySelector<HTMLElement>(FOCUSABLE)
    focusable?.focus()
  }

  const handleWrapperClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open || pending) return
    const target = event.target as HTMLElement
    if (dialog.contains(target)) return
    const control = target.closest(FOCUSABLE)
    if (!control || control.getAttribute('aria-disabled') === 'true') return
    confirmed.current = false
    setMessage(undefined)
    dialog.showModal()
  }

  const handleConfirm = async () => {
    try {
      setPending(true)
      const error = await onConfirm()
      if (typeof error === 'string') {
        setMessage(error)
        return
      }
      const wasOpen = dialogRef.current?.open === true
      confirmed.current = true
      close()
      onConfirmed?.(wasOpen)
    } catch {
      setMessage('Could not complete the action. Try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div ref={wrapperRef} className="inline-block" onClick={handleWrapperClick}>
      {trigger}
      <dialog
        ref={dialogRef}
        className="modal"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        onClose={returnFocusToTrigger}
      >
        <div className="modal-box max-w-sm">
          <h2 id={`${id}-title`} className="text-lg font-semibold">
            {title}
          </h2>
          <p id={`${id}-body`} className="mt-2 text-sm text-base-content/70">
            {body}
          </p>
          {message && (
            <p role="alert" className="mt-2 text-sm text-error">
              {message}
            </p>
          )}
          <div className="mt-6 flex justify-end gap-2">
            <form method="dialog">
              <button className="btn btn-ghost" disabled={pending}>
                {cancelLabel}
              </button>
            </form>
            <button
              type="button"
              onClick={() => {
                void handleConfirm()
              }}
              disabled={pending}
              className={`btn ${destructive ? 'btn-error' : 'btn-primary'}`}
            >
              {pending ? (
                <span
                  className="loading loading-spinner size-4"
                  aria-hidden="true"
                />
              ) : null}
              {confirmLabel}
            </button>
          </div>
        </div>
        <form method="dialog" className="modal-backdrop">
          <button aria-label="Close dialog">close</button>
        </form>
      </dialog>
    </div>
  )
}
