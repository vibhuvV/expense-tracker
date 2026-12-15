import { useForm } from '@tanstack/react-form'
import { useId, useRef, useState } from 'react'
import { z } from 'zod'

import { DatePicker } from '../../../components/date-picker'
import { Modal } from '../../../components/modal'
import { Money } from '../../../components/money'
import { formatMoney, parseAmount } from '../../../lib/money'
import { readGoalError } from '../client/request-error'
import { goalEntryInput } from '../schema'

export type GoalEntryKind = 'add' | 'withdraw'

/**
 * What an entry sends: the raw draft, the amount still un-parsed — the
 * entry input schema turns it into paise exactly once, server-side, and
 * the withdraw server function applies the sign (AC11.1).
 */
export type GoalEntryPayload = {
  goalId: string
  amount: string
  date: string
  note?: string
}

/**
 * The dialog validates the RAW draft (the amount is still the user's
 * string) against the feature contract's own field schemas — one source
 * of truth, no duplicated messages. The `.in` half of each pipe keeps the
 * contract's checks and messages but drops the TRANSFORMS (the same
 * reasoning as the transaction dialog): the raw string must reach the
 * server, where the schema parses it into paise exactly once. The amount
 * is ALWAYS the positive moved amount — the withdraw server function
 * negates it, so the sign decision never depends on client input.
 */
const draftSchema = z.strictObject({
  amount: goalEntryInput.shape.amount.in,
  date: goalEntryInput.shape.date,
  note: goalEntryInput.shape.note.unwrap().in,
})

interface GoalEntryDialogProps {
  /** The entry target — the card's goal (id for the payload). */
  goal: {
    id: string
    name: string
    currency: string
    /** Signed saved paise — the withdraw guard's available amount. */
    savedMinor: number
  }
  kind: GoalEntryKind
  /** The server-provided "today" — the entry date default (ADR-0006). */
  today: string
  onSave: (payload: GoalEntryPayload) => Promise<unknown>
}

function fieldError(errors: readonly unknown[]): string | undefined {
  for (const error of errors) {
    if (typeof error === 'string') return error
    if (
      error &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
    ) {
      return error.message
    }
  }
}

function ErrorText({ id, message }: { id: string; message?: string }) {
  return (
    <p
      id={message ? id : undefined}
      role={message ? 'alert' : undefined}
      className="field-msg-fade min-h-5 text-sm text-error"
    >
      {message}
    </p>
  )
}

/**
 * Add funds / withdraw dialog (AC11.1/AC11.3). Trigger-based like the
 * category dialog; entries NEVER create transactions (AC11.3) — this
 * only records a goal entry. Withdraw is client-guarded against going
 * below what is available; the server stays the real boundary.
 */
export function GoalEntryDialog({
  goal,
  kind,
  today,
  onSave,
}: GoalEntryDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const amountInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const withdrawing = kind === 'withdraw'
  // Negative saved balances allow no withdraw at all.
  const availableMinor = Math.max(goal.savedMinor, 0)
  const title = withdrawing
    ? `Withdraw from ${goal.name}`
    : `Add funds to ${goal.name}`
  const clearField = (name: string) => {
    if (fields[name]) setFields((previous) => ({ ...previous, [name]: '' }))
    if (message) setMessage(undefined)
  }

  const form = useForm({
    defaultValues: { amount: '', date: today, note: '' },
    // A submit click must always revalidate fresh (see transaction-dialog):
    // a latched stale onBlur error would flip canSubmit false and make the
    // first submit silently do nothing.
    canSubmitWhenInvalid: true,
    validators: {
      onSubmit: draftSchema,
    },
    onSubmit: async ({ value }) => {
      setMessage(undefined)
      setFields({})
      // Client-side withdraw guard (mirror of the service invariant):
      // never propose taking out more than the goal has saved.
      if (withdrawing) {
        try {
          const requested = parseAmount(value.amount)
          if (requested > availableMinor) {
            setFields({
              amount: `That is more than the ${formatMoney(availableMinor, goal.currency)} saved so far.`,
            })
            return
          }
        } catch {
          // Unparseable amounts are blocked by the schema before this runs.
        }
      }
      try {
        await onSave({
          goalId: goal.id,
          amount: value.amount,
          date: value.date,
          ...(value.note.trim() !== '' ? { note: value.note } : {}),
        })
        dialog.current?.close()
      } catch (error) {
        const details = await readGoalError(
          error,
          'Could not record the entry. Try again.',
        )
        const reported = Object.keys(details.fields)
        setFields(details.fields)
        if (
          reported.length === 0 ||
          reported.some((field) => !['amount', 'date', 'note'].includes(field))
        ) {
          setMessage(details.message)
        }
        if (details.fields.amount) {
          requestAnimationFrame(() => {
            if (dialog.current?.open) amountInput.current?.focus()
          })
        }
      }
    },
  })

  const open = () => {
    if (form.state.isSubmitting) return
    // Nothing saved yet → there is nothing to withdraw (guarded again on
    // submit; the server stays the real boundary).
    if (withdrawing && availableMinor === 0) return
    form.reset()
    setMessage(undefined)
    setFields({})
    dialog.current?.showModal()
    amountInput.current?.focus()
  }

  return (
    <>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <button
            ref={trigger}
            type="button"
            className={`btn btn-sm ${withdrawing ? 'btn-ghost' : 'btn-primary'}`}
            aria-disabled={
              submitting || (withdrawing && availableMinor === 0) || undefined
            }
            aria-haspopup="dialog"
            aria-label={`${withdrawing ? 'Withdraw from' : 'Add funds to'} ${goal.name}`}
            onClick={open}
          >
            {withdrawing ? 'Withdraw' : 'Add funds'}
          </button>
        )}
      </form.Subscribe>
      <Modal
        dialogRef={dialog}
        title={title}
        onClose={() => trigger.current?.focus()}
        form={{
          id: `${id}-form`,
          noValidate: true,
          onSubmit: (event) => {
            event.preventDefault()
            void form.handleSubmit()
          },
        }}
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => dialog.current?.close()}
            >
              Cancel
            </button>
            <form.Subscribe selector={(state) => state.isSubmitting}>
              {(submitting) => (
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  {submitting && (
                    <span
                      className="loading loading-spinner size-4"
                      aria-hidden="true"
                    />
                  )}
                  {withdrawing ? 'Withdraw' : 'Add funds'}
                </button>
              )}
            </form.Subscribe>
          </>
        }
      >
        <div className="space-y-4">
          {withdrawing && (
            <p className="text-sm text-base-content/70">
              Available to withdraw:{' '}
              <Money
                value={formatMoney(availableMinor, goal.currency)}
                className="font-medium"
              />
            </p>
          )}
          {message && (
            <div role="alert" className="alert alert-error text-sm">
              {message}
            </div>
          )}
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <fieldset disabled={submitting} className="min-w-0 space-y-4">
                <form.Field
                  name="amount"
                  validators={{
                    onBlur: goalEntryInput.shape.amount.in,
                  }}
                >
                  {(field) => {
                    const error =
                      fields.amount || fieldError(field.state.meta.errors)
                    let preview: string | undefined
                    try {
                      preview = formatMoney(
                        parseAmount(field.state.value),
                        goal.currency,
                      )
                    } catch {
                      // Instant-feedback preview only; the schema reports why.
                    }
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-amount`}
                          className="block text-sm font-medium"
                        >
                          Amount
                        </label>
                        <div className="relative">
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-sm text-base-content/60"
                          >
                            ₹
                          </span>
                          <input
                            ref={amountInput}
                            id={`${id}-amount`}
                            className="input w-full pl-8 tabular-nums"
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="e.g. 2,500"
                            value={field.state.value}
                            aria-invalid={!!error}
                            aria-describedby={
                              error ? `${id}-amount-error` : undefined
                            }
                            onBlur={field.handleBlur}
                            onChange={(event) => {
                              clearField('amount')
                              field.handleChange(event.target.value)
                            }}
                          />
                        </div>
                        {preview && !error && (
                          <p className="text-sm text-base-content/60">
                            {withdrawing ? 'Takes out' : 'Adds'}{' '}
                            <Money value={preview} className="font-medium" />
                          </p>
                        )}
                        <ErrorText id={`${id}-amount-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field
                  name="date"
                  validators={{ onBlur: goalEntryInput.shape.date }}
                >
                  {(field) => {
                    const error =
                      fields.date || fieldError(field.state.meta.errors)
                    return (
                      <div>
                        <DatePicker
                          id={`${id}-date`}
                          label="Date"
                          value={field.state.value}
                          onChange={(iso) => {
                            clearField('date')
                            field.handleChange(iso)
                          }}
                          onBlur={field.handleBlur}
                          today={today}
                          describedBy={error ? `${id}-date-error` : undefined}
                        />
                        <ErrorText id={`${id}-date-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field name="note">
                  {(field) => {
                    const error =
                      fields.note || fieldError(field.state.meta.errors)
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-note`}
                          className="block text-sm font-medium"
                        >
                          Note
                        </label>
                        <textarea
                          id={`${id}-note`}
                          className="textarea w-full"
                          rows={2}
                          maxLength={500}
                          placeholder="Optional — up to 500 characters"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error
                              ? `${id}-note-error ${id}-note-count`
                              : `${id}-note-count`
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            clearField('note')
                            field.handleChange(event.target.value)
                          }}
                        />
                        <p
                          id={`${id}-note-count`}
                          className="text-right text-xs text-base-content/60 tabular-nums"
                        >
                          {field.state.value.length}/500
                        </p>
                        <ErrorText id={`${id}-note-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>
              </fieldset>
            )}
          </form.Subscribe>
        </div>
      </Modal>
    </>
  )
}
