import { cleanup, render } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'

import { Modal } from '../../src/components/modal'

/*
 * The browser-mode tests run without the app stylesheet (see the dialog
 * tests), so this file injects the few utility classes the Modal anatomy
 * relies on — flex column, the 85dvh cap on the box, and the body as the
 * only scroll region — plus the static dialog positioning the other dialog
 * tests use. That makes the scroll/containment assertions below real
 * browser behaviour, not just class-string checks.
 */
document.head.insertAdjacentHTML(
  'beforeend',
  `<style>
    dialog[open] { position: static !important; margin: 0 !important; }
    .flex { display: flex; }
    .flex-col { flex-direction: column; }
    .shrink-0 { flex-shrink: 0; }
    .min-h-0 { min-height: 0; }
    .flex-1 { flex: 1 1 0%; }
    .overflow-y-auto { overflow-y: auto; }
    .overflow-hidden { overflow: hidden; }
    .max-h-\\[85dvh\\] { max-height: 85dvh; }
    .text-center { text-align: center; }
    .text-start { text-align: start; }
  </style>`,
)

afterEach(cleanup)

interface HarnessProps {
  closeOnBackdrop?: boolean
  withForm?: boolean
  onSubmit?: () => void
  /** Mount everything inside a `text-center` ancestor (the empty-state case). */
  centered?: boolean
}

/**
 * Opens the dialog imperatively from a user gesture — the only supported
 * way (showModal inside the gesture task), exactly like the app's dialogs.
 */
function Harness({ closeOnBackdrop, withForm, onSubmit, centered }: HarnessProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [submits, setSubmits] = useState(0)
  const content = (
    <>
      <button type="button" onClick={() => dialog.current?.showModal()}>
        Open
      </button>
      <div data-testid="outside" style={{ height: 40 }}>
        outside
      </div>
      <Modal
        dialogRef={dialog}
        title="Test dialog"
        describedById="test-description"
        closeOnBackdrop={closeOnBackdrop}
        form={
          withForm
            ? {
                onSubmit: (event) => {
                  event.preventDefault()
                  setSubmits((count) => count + 1)
                },
              }
            : undefined
        }
        footer={
          <button type={withForm ? 'submit' : 'button'} onClick={onSubmit}>
            OK
          </button>
        }
      >
        <p id="test-description">Describes the dialog</p>
        {withForm && (
          <div className="space-y-4">
            <label htmlFor="harness-field">Field</label>
            <input id="harness-field" aria-label="Field" />
          </div>
        )}
        <div data-testid="tall-content" style={{ height: 2000 }} />
      </Modal>
      <output data-testid="submit-count">{submits}</output>
    </>
  )
  if (centered) return <div className="text-center">{content}</div>
  return <div>{content}</div>
}

async function openDialog(closeOnBackdrop?: boolean) {
  render(<Harness closeOnBackdrop={closeOnBackdrop} />)
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Test dialog' })
  await expect.element(dialog).toBeVisible()
  return dialog.element() as HTMLDialogElement
}

test('anatomy: named header with close button, scrollable body, visible footer', async () => {
  const dialogEl = await openDialog()

  const header = dialogEl.querySelector<HTMLElement>('[data-slot="header"]')!
  const body = dialogEl.querySelector<HTMLElement>('[data-slot="body"]')!
  const footer = dialogEl.querySelector<HTMLElement>('[data-slot="footer"]')!

  // aria: the dialog is named by the header title and described by the body.
  expect(header.querySelector('h2')?.textContent).toBe('Test dialog')
  expect(dialogEl.getAttribute('aria-labelledby')).toBe(
    header.querySelector('h2')?.id,
  )
  expect(dialogEl.getAttribute('aria-describedby')).toBe('test-description')
  expect(body.querySelector('#test-description')?.textContent).toBe(
    'Describes the dialog',
  )

  // Header and footer are separate slots; the body content lives only in the
  // body region (header/footer can never scroll away with it).
  expect(body.contains(header)).toBe(false)
  expect(body.contains(footer)).toBe(false)
  expect(
    header.querySelector('button[aria-label="Close dialog"]'),
  ).not.toBeNull()
  expect(footer.textContent).toContain('OK')

  // The box is capped at ~85dvh and never scrolls itself; the body region is
  // the scroll container and actually scrolls with the tall content.
  const box = dialogEl.querySelector<HTMLElement>('.modal-box')!
  const boxStyles = getComputedStyle(box)
  expect(boxStyles.overflow).toBe('hidden')
  expect(Number.isNaN(parseFloat(boxStyles.maxHeight))).toBe(false)
  expect(
    Math.abs(parseFloat(boxStyles.maxHeight) - window.innerHeight * 0.85),
  ).toBeLessThan(2)
  const bodyStyles = getComputedStyle(body)
  expect(bodyStyles.overflowY).toBe('auto')
  expect(body.scrollHeight).toBeGreaterThan(body.clientHeight)

  // With the body overflowing, header and footer still sit fully outside it.
  const headerRect = header.getBoundingClientRect()
  const bodyRect = body.getBoundingClientRect()
  const footerRect = footer.getBoundingClientRect()
  expect(headerRect.height).toBeGreaterThan(0)
  expect(footerRect.height).toBeGreaterThan(0)
  expect(headerRect.bottom).toBeLessThanOrEqual(bodyRect.top)
  expect(footerRect.top).toBeGreaterThanOrEqual(bodyRect.bottom)
})

test('focus starts inside the dialog and Tab cycles within it', async () => {
  const dialogEl = await openDialog()

  // Native showModal focuses the first focusable (the header close button).
  const firstFocus = document.activeElement as HTMLElement
  expect(dialogEl.contains(firstFocus)).toBe(true)

  await userEvent.keyboard('{Tab}')
  await userEvent.keyboard('{Tab}')
  await userEvent.keyboard('{Tab}')
  // focus-trap keeps the cycle inside the dialog (wraps past the last
  // focusable back to the first).
  expect(dialogEl.contains(document.activeElement)).toBe(true)
})

test('Escape closes the dialog and returns focus to the trigger', async () => {
  render(<Harness />)
  const trigger = page.getByRole('button', { name: 'Open' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Test dialog' })
  await expect.element(dialog).toBeVisible()

  await userEvent.keyboard('{Escape}')
  await expect.element(dialog).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()
})

test('clicking the backdrop closes by default and returns focus', async () => {
  render(<Harness />)
  const trigger = page.getByRole('button', { name: 'Open' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Test dialog' })
  await expect.element(dialog).toBeVisible()

  // Two "Close dialog" buttons exist with the default config: the header
  // close button and the daisyUI backdrop form button. Without the app
  // stylesheet the backdrop is a plain in-flow form, so click its button
  // directly — the same mechanism a real backdrop tap routes through.
  const closeButtons = page
    .getByRole('button', { name: 'Close dialog' })
    .elements()
  expect(closeButtons.length).toBe(2)
  ;(closeButtons[1] as HTMLElement).click()

  await expect.element(dialog).not.toBeInTheDocument()
  await expect.element(trigger).toHaveFocus()
})

test('closeOnBackdrop=false removes the backdrop dismissal entirely', async () => {
  const dialogEl = await openDialog(false)

  // Only the header close button remains; no backdrop form is rendered, so
  // an outside click can never dismiss the dialog. (A real pointer click on
  // the inert background cannot even land — Playwright actionability times
  // out — so dispatch the click synthetically and assert nothing closes.)
  expect(
    page.getByRole('button', { name: 'Close dialog' }).elements().length,
  ).toBe(1)
  ;(page.getByTestId('outside').element() as HTMLElement).click()

  const dialog = page.getByRole('dialog', { name: 'Test dialog' })
  await expect.element(dialog).toBeVisible()
  expect(dialogEl.open).toBe(true)

  // Escape still works — that path belongs to the native dialog.
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog).not.toBeInTheDocument()
})

test('a form modal submits from the footer button and implicitly on Enter', async () => {
  render(<Harness withForm />)
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Test dialog' })
  await expect.element(dialog).toBeVisible()

  const count = page.getByTestId('submit-count')
  expect(count).toHaveTextContent('0')

  // Footer submit button (the footer is part of the wrapper form).
  await dialog.getByRole('button', { name: 'OK' }).click()
  await expect.element(count).toHaveTextContent('1')

  // Implicit submission: Enter inside a body input submits the same form.
  await dialog.getByRole('textbox', { name: 'Field' }).fill('value')
  await userEvent.keyboard('{Enter}')
  await expect.element(count).toHaveTextContent('2')
})

test('the header close button closes the dialog', async () => {
  render(<Harness />)
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Test dialog' })
  await expect.element(dialog).toBeVisible()

  await page.getByRole('button', { name: 'Close dialog' }).first().click()
  await expect.element(dialog).not.toBeInTheDocument()
})

test('a dialog inside a text-center ancestor keeps its own left alignment', async () => {
  // Regression: a native <dialog> inherits CSS from its DOM ancestors even
  // though it DISPLAYS in the top layer — the net-worth empty state mounts
  // the account dialog inside a text-center block, and every label followed
  // suit. The Modal re-anchors alignment with text-start at the dialog root.
  render(<Harness centered withForm />)
  await page.getByRole('button', { name: 'Open' }).click()
  const dialog = page.getByRole('dialog', { name: 'Test dialog' })
  await expect.element(dialog).toBeVisible()

  const label = dialog.element().querySelector('label[for="harness-field"]')!
  expect(getComputedStyle(label).textAlign).toBe('start')
})
