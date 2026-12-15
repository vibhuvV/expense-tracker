import { useForm } from '@tanstack/react-form'
import { Pencil, Plus } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { z } from 'zod'

import { TooltipButton } from '../../../components/tooltip-button'
import { DatePicker } from '../../../components/date-picker'
import { Modal } from '../../../components/modal'
import { Money } from '../../../components/money'
import { formatMoney, parseAmount } from '../../../lib/money'
import { isIsoDate } from '../../../lib/dates'
import { readGoalError } from '../client/request-error'
import { createGoalInput, type GoalDto } from '../schema'

/**
 * The dialog validates the RAW draft (the target amount is still the
 * user's string) against the feature contract's own field schemas — one
 * source of truth, no duplicated messages. The `.in` half of the amount
 * pipe keeps the contract's checks and messages but drops the TRANSFORM
 * (same reasoning as the transaction dialog): the raw string must reach
 * the server, where the schema parses it into paise exactly once.
 */
const draftSchema = z.strictObject({
  name: createGoalInput.shape.name,
  target: createGoalInput.shape.target.in,
  // The optional target date travels as '' (no date) or an ISO day.
  targetDate: z
    .string()
    .refine(
      (value) => value === '' || isIsoDate(value),
      'Enter a real date in YYYY-MM-DD format.',
    ),
})

export type GoalDialogPayload =
  | { kind: 'create'; name: string; target: string; targetDate?: string }
  | {
      kind: 'edit'
      id: string
      changes: {
        name?: string
        target?: string
        targetDate?: string | null
      }
    }

interface GoalDialogProps {
  /** The server-provided "today" — the DatePicker's anchor (ADR-0006). */
  today: string
  /** Present → edit that goal; absent → create a new one. */
  goal?: GoalDto
  disabled?: boolean
  onSave: (payload: GoalDialogPayload) => Promise<unknown>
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
  // The slot always keeps its line height and eases the text in
  // (field-msg-fade): a popped-in error paragraph would re-centre the
  // modal and shift every field mid-interaction.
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
 * Create/edit goal dialog (AC11.1). Trigger-based like the category
 * dialog: the trigger opens the native <dialog> synchronously inside the
 * click. Edits send only the changed fields — `targetDate: null` is how
 * the contract CLEARS the date, an omitted key keeps it.
 */
export function GoalDialog({ today, goal, disabled, onSave }: GoalDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const editing = goal !== undefined
  const title = editing ? 'Edit goal' : 'New goal'
  const clearField = (name: string) => {
    if (fields[name]) setFields((previous) => ({ ...previous, [name]: '' }))
    if (message) setMessage(undefined)
  }

  const form = useForm({
    defaultValues: {
      name: goal?.name ?? '',
      target: goal ? formatMoney(goal.targetMinor, goal.currency) : '',
      targetDate: goal?.targetDate ?? '',
    },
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
      try {
        if (editing) {
          const changes: NonNullable<
            Extract<GoalDialogPayload, { kind: 'edit' }>['changes']
          > = {}
          if (value.name !== goal.name) changes.name = value.name
          try {
            if (parseAmount(value.target) !== goal.targetMinor)
              changes.target = value.target
          } catch {
            // Unparseable targets are blocked by the schema before this runs.
          }
          if (value.targetDate === '') {
            if (goal.targetDate !== null) changes.targetDate = null // clears
          } else if (value.targetDate !== goal.targetDate) {
            changes.targetDate = value.targetDate
          }
          // A no-op save just closes; otherwise close only after success.
          if (Object.keys(changes).length > 0)
            await onSave({ kind: 'edit', id: goal.id, changes })
        } else {
          await onSave({
            kind: 'create',
            name: value.name,
            target: value.target,
            ...(value.targetDate !== ''
              ? { targetDate: value.targetDate }
              : {}),
          })
        }
        dialog.current?.close()
      } catch (error) {
        const details = await readGoalError(
          error,
          'Could not save the goal. Try again.',
        )
        const reported = Object.keys(details.fields)
        setFields(details.fields)
        if (
          reported.length === 0 ||
          reported.some(
            (field) => !['name', 'target', 'targetDate'].includes(field),
          )
        ) {
          setMessage(details.message)
        }
        if (details.fields.name) {
          requestAnimationFrame(() => {
            if (dialog.current?.open) nameInput.current?.focus()
          })
        }
      }
    },
  })

  const open = () => {
    if (disabled || form.state.isSubmitting) return
    form.reset()
    setMessage(undefined)
    setFields({})
    dialog.current?.showModal()
    nameInput.current?.focus()
  }

  return (
    <>
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(submitting) => (
          <TooltipButton
            ref={trigger}
            type="button"
            className={`btn ${editing ? 'btn-ghost btn-square btn-sm' : 'btn-primary'}`}
            aria-disabled={disabled || submitting || undefined}
            aria-haspopup="dialog"
            tooltip={goal ? 'Edit goal' : undefined}
            aria-label={goal ? `Edit ${goal.name}` : undefined}
            onClick={open}
          >
            {!editing && <Plus aria-hidden="true" className="size-4" />}
            {editing ? (
              <Pencil className="size-4" aria-hidden="true" />
            ) : (
              'New goal'
            )}
          </TooltipButton>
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
                  {editing ? 'Save changes' : 'Create goal'}
                </button>
              )}
            </form.Subscribe>
          </>
        }
      >
        <div className="space-y-4">
          {message && (
            <div role="alert" className="alert alert-error text-sm">
              {message}
            </div>
          )}
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <fieldset disabled={submitting} className="min-w-0 space-y-4">
                <form.Field
                  name="name"
                  validators={{ onBlur: createGoalInput.shape.name }}
                >
                  {(field) => {
                    const error =
                      fields.name || fieldError(field.state.meta.errors)
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-name`}
                          className="block text-sm font-medium"
                        >
                          Name
                        </label>
                        <input
                          ref={nameInput}
                          id={`${id}-name`}
                          className="input w-full"
                          maxLength={40}
                          placeholder="e.g. Japan trip"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error ? `${id}-name-error` : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            clearField('name')
                            field.handleChange(event.target.value)
                          }}
                        />
                        <ErrorText id={`${id}-name-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field
                  name="target"
                  validators={{
                    onBlur: createGoalInput.shape.target.in,
                  }}
                >
                  {(field) => {
                    const error =
                      fields.target || fieldError(field.state.meta.errors)
                    let preview: string | undefined
                    try {
                      preview = formatMoney(
                        parseAmount(field.state.value),
                        goal?.currency ?? 'INR',
                      )
                    } catch {
                      // Instant-feedback preview only; the schema reports why.
                    }
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-target`}
                          className="block text-sm font-medium"
                        >
                          Target amount
                        </label>
                        <div className="relative">
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-sm text-base-content/60"
                          >
                            ₹
                          </span>
                          <input
                            id={`${id}-target`}
                            className="input w-full pl-8 tabular-nums"
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="e.g. 1,50,000"
                            value={field.state.value}
                            aria-invalid={!!error}
                            aria-describedby={
                              error ? `${id}-target-error` : undefined
                            }
                            onBlur={field.handleBlur}
                            onChange={(event) => {
                              clearField('target')
                              field.handleChange(event.target.value)
                            }}
                          />
                        </div>
                        {preview && !error && (
                          <p className="text-sm text-base-content/60">
                            Target of{' '}
                            <Money value={preview} className="font-medium" />
                          </p>
                        )}
                        <ErrorText id={`${id}-target-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field name="targetDate">
                  {(field) => {
                    const error =
                      fields.targetDate || fieldError(field.state.meta.errors)
                    return (
                      <div>
                        <DatePicker
                          id={`${id}-target-date`}
                          label="Target date (optional)"
                          value={field.state.value}
                          onChange={(iso) => {
                            clearField('targetDate')
                            field.handleChange(iso)
                          }}
                          onBlur={field.handleBlur}
                          today={today}
                          min={today}
                          describedBy={
                            error ? `${id}-target-date-error` : undefined
                          }
                        />
                        <div className="flex items-center justify-between gap-2">
                          {error ? (
                            <ErrorText
                              id={`${id}-target-date-error`}
                              message={error}
                            />
                          ) : (
                            <span />
                          )}
                          {(editing
                            ? goal.targetDate !== null
                            : field.state.value !== '') && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => field.handleChange('')}
                            >
                              Clear date
                            </button>
                          )}
                        </div>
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
