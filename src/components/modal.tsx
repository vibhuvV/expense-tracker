import { X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { FocusTrap } from 'focus-trap-react'
import type { ReactNode, Ref } from 'react'

import { TooltipButton } from './tooltip-button'

export interface ModalProps {
  /** Ref to the native <dialog>; the caller opens it with showModal(). */
  dialogRef?: Ref<HTMLDialogElement>
  /** The dialog's accessible name, rendered in the header. */
  title: ReactNode
  /** Id for the title element (defaults to a generated id). */
  titleId?: string
  /** Id of an element that describes the whole dialog (aria-describedby). */
  describedById?: string
  /** Body content — the only region that scrolls. */
  children: ReactNode
  /** Action row under the body; stays visible while the body scrolls. */
  footer?: ReactNode
  /**
   * Close when the backdrop is clicked (default true). Set false for dialogs
   * where an accidental outside click would throw away in-progress work.
   */
  closeOnBackdrop?: boolean
  /** Native `close` event: Escape, close button, backdrop or .close(). */
  onClose?: () => void
  /** Extra <dialog> classes, e.g. `modal-bottom sm:modal-middle`. */
  className?: string
  /** Extra modal-box classes, e.g. `max-w-sm`. */
  boxClassName?: string
  /**
   * Attributes for a <form> wrapping header, body and footer (layout comes
   * from the slots, so the form itself is a plain flex column): footer
   * submit buttons keep native form semantics, including implicit
   * submission on Enter.
   */
  form?: Omit<
    React.FormHTMLAttributes<HTMLFormElement>,
    'children' | 'className' | 'style'
  >
}

/**
 * The shared dialog primitive every app dialog is built on (owner fix #4).
 * One anatomy: a header (title + close button), a body that is the ONLY
 * scrollable region, and an optional always-visible footer for actions.
 * The box is capped at ~85dvh and never scrolls itself, so long forms
 * scroll in the body while the actions stay reachable on phones.
 *
 * It renders a native <dialog> (daisyUI `modal`): the browser provides
 * Escape-to-close and focus restoration to the previously focused element,
 * and the native `close` event drives `onClose` for state cleanup.
 * focus-trap-react owns the tab-cycling focus trap (its trap stack also
 * copes with dialogs stacked on top of each other): the trap's container is
 * the dialog element itself, activated while the dialog is open, but it
 * never moves focus on its own — initial focus belongs to the browser (and
 * to callers that focus a specific field), final restoration to the dialog.
 * Open the dialog by calling `showModal()` on `dialogRef` inside your own
 * event handler — a synchronous call within the user gesture (an
 * effect-opened modal breaks trusted radio clicks in Chromium; see
 * transaction-dialog).
 */
export function Modal({
  dialogRef,
  title,
  titleId,
  describedById,
  children,
  footer,
  closeOnBackdrop = true,
  onClose,
  className,
  boxClassName,
  form,
}: ModalProps) {
  const generatedTitleId = useId()
  const headingId = titleId ?? generatedTitleId
  // The caller keeps a ref for showModal(); the header close button closes
  // through this internal one, and focus-trap uses the element itself as its
  // container.
  const internalRef = useRef<HTMLDialogElement>(null)
  const [dialogElement, setDialogElement] = useState<HTMLDialogElement | null>(
    null,
  )
  // Mirrors dialog.open: focus-trap is active only while the dialog is up.
  // React has no onOpen for <dialog>, so listen natively.
  const [open, setOpen] = useState(false)
  // Stable identity keeps FocusTrap from re-reading its containers each render.
  const trapContainers = useMemo(
    () => (dialogElement ? [dialogElement] : []),
    [dialogElement],
  )
  useEffect(() => {
    const dialog = internalRef.current
    if (!dialog) return
    const handleOpen = () => setOpen(true)
    const handleClose = () => setOpen(false)
    dialog.addEventListener('open', handleOpen)
    dialog.addEventListener('close', handleClose)
    return () => {
      dialog.removeEventListener('open', handleOpen)
      dialog.removeEventListener('close', handleClose)
    }
  }, [])
  const setDialog = (element: HTMLDialogElement | null) => {
    internalRef.current = element
    setDialogElement(element)
    if (typeof dialogRef === 'function') dialogRef(element)
    else if (dialogRef) dialogRef.current = element
  }

  const header = (
    <header
      data-slot="header"
      className="flex shrink-0 items-start justify-between gap-3 pb-4"
    >
      <h2
        id={headingId}
        className="text-xl leading-7 font-semibold tracking-tight wrap-anywhere"
      >
        {title}
      </h2>
      <TooltipButton
        type="button"
        className="-mr-1 btn btn-square btn-ghost btn-sm"
        aria-label="Close dialog"
        onClick={() => internalRef.current?.close()}
      >
        <X aria-hidden="true" className="size-5" />
      </TooltipButton>
    </header>
  )
  const body = (
    <div data-slot="body" className="min-h-0 flex-1 overflow-y-auto px-1">
      {children}
    </div>
  )
  const content = (
    <>
      {header}
      {body}
      {footer && (
        <footer
          data-slot="footer"
          className="mt-3 flex shrink-0 flex-wrap justify-end gap-2 border-t border-base-300/60 pt-3"
        >
          {footer}
        </footer>
      )}
    </>
  )

  return (
    <dialog
      ref={setDialog}
      // `text-start` re-anchors text alignment at the dialog root: a native
      // <dialog> inherits CSS from its DOM ancestors even though it DISPLAYS
      // in the top layer, so a dialog mounted inside a `text-center` block
      // (an empty state's action, for example) would otherwise centre every
      // label and input in the form.
      className={`modal text-start ${className ?? ''}`}
      aria-labelledby={headingId}
      aria-describedby={describedById}
      onClose={onClose}
    >
      <div
        className={`modal-box flex max-h-[85dvh] flex-col overflow-hidden ${boxClassName ?? ''}`}
      >
        {form ? (
          <form {...form} className="flex min-h-0 flex-1 flex-col">
            {content}
          </form>
        ) : (
          content
        )}
      </div>
      {closeOnBackdrop !== false && (
        <form method="dialog" className="modal-backdrop">
          <button aria-label="Close dialog">close</button>
        </form>
      )}
      {/* Renders nothing; the trap boundary is the dialog element itself. */}
      <FocusTrap
        active={open && trapContainers.length > 0}
        containerElements={trapContainers}
        focusTrapOptions={{
          // Escape belongs to the native dialog (cancel → close → onClose).
          escapeDeactivates: false,
          // The browser (or the caller's field focus) already placed focus;
          // the trap must not yank it to the first focusable on activate.
          initialFocus: false,
          // Focus restoration is the native dialog's job on close.
          returnFocusOnDeactivate: false,
          // Clicks outside the box (backdrop form, stacked dialogs) are
          // handled by the native dialog, not the trap.
          allowOutsideClick: true,
        }}
      />
    </dialog>
  )
}
