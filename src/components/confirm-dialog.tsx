import { useRef, useState } from 'react'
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
  /** Runs when the confirm button is pressed. The dialog closes after it settles. */
  onConfirm: () => void | Promise<void>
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
}: ConfirmDialogProps) {
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [pending, setPending] = useState(false)

  const close = () => dialogRef.current?.close()

  const returnFocusToTrigger = () => {
    const focusable = wrapperRef.current?.querySelector<HTMLElement>(FOCUSABLE)
    focusable?.focus()
  }

  const handleWrapperClick = (event: React.MouseEvent<HTMLSpanElement>) => {
    const dialog = dialogRef.current
    if (dialog?.open) return
    const target = event.target as HTMLElement
    if (!target.closest(FOCUSABLE)) return
    dialog?.showModal()
  }

  const handleConfirm = async () => {
    try {
      setPending(true)
      await onConfirm()
      close()
    } finally {
      setPending(false)
    }
  }

  return (
    <span ref={wrapperRef} onClick={handleWrapperClick}>
      {trigger}
      <dialog ref={dialogRef} className="modal" onClose={returnFocusToTrigger}>
        <div className="modal-box max-w-sm">
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-2 text-sm text-base-content/70">{body}</p>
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
    </span>
  )
}
