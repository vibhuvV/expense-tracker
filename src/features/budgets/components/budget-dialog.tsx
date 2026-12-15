import { useForm } from '@tanstack/react-form'
import { Plus } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { z } from 'zod'

import { Money } from '../../../components/money'
import { Modal } from '../../../components/modal'
import { formatMonthHeading } from '../../../components/format'
import { formatMoney, parseAmount } from '../../../lib/money'
import { readBudgetError } from '../client/request-error'
import { setBudgetInput, type BudgetProgress } from '../schema'

/**
 * The dialog validates the RAW draft (the amount is still the user's
 * string) against the feature contract's own field schemas — one source
 * of truth, no duplicated messages. The `.in` half of the amount pipe
 * keeps the contract's checks and messages but drops the TRANSFORM (the
 * same reasoning as the transaction dialog): the raw string must reach
 * the server, where the schema parses it into paise exactly once.
 */
const draftSchema = z.strictObject({
  categoryId: setBudgetInput.shape.categoryId,
  amount: setBudgetInput.shape.amount.in,
})

/** One pickable category for create mode (an active expense category). */
export interface BudgetCategoryOption {
  id: string
  name: string
}

interface BudgetDialogProps {
  /** The month the budget takes effect from (the page's URL month). */
  month: string
  /** Active expense categories — create mode only (edit fixes the row). */
  categories?: BudgetCategoryOption[]
  /** Present → edit that budget's amount; absent → create a new one. */
  budget?: BudgetProgress
  disabled?: boolean
  /**
   * Receives the validated draft: the amount stays the RAW user string —
   * the page's mutation hands it to setBudget, whose schema parses it.
   */
  onSave: (value: { categoryId: string; amount: string }) => Promise<unknown>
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
 * Set/edit budget dialog (AC8.1/AC8.3). Trigger-based like the category
 * dialog: the trigger opens the native <dialog> synchronously inside the
 * click (the pattern the transaction dialog documents for Chromium radio
 * clicks). One value per month — the dialog states the month it applies
 * to; the server refuses past months, the client mirrors that with a
 * disabled note.
 */
export function BudgetDialog({
  month,
  categories = [],
  budget,
  disabled,
  onSave,
}: BudgetDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const amountInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const editing = budget !== undefined
  const title = editing ? 'Edit budget' : 'Set budget'
  const clearField = (name: string) => {
    if (fields[name]) setFields((previous) => ({ ...previous, [name]: '' }))
    if (message) setMessage(undefined)
  }

  const form = useForm({
    defaultValues: {
      categoryId: budget?.categoryId ?? '',
      amount: budget ? formatMoney(budget.budgetMinor, budget.currency) : '',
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
        await onSave({ categoryId: value.categoryId, amount: value.amount })
        dialog.current?.close()
      } catch (error) {
        const details = await readBudgetError(
          error,
          'Could not save the budget. Try again.',
        )
        const reported = Object.keys(details.fields)
        setFields(details.fields)
        if (
          reported.length === 0 ||
          reported.some((field) => !['amount', 'categoryId'].includes(field))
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
    if (disabled || form.state.isSubmitting) return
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
            className={`btn ${editing ? 'btn-ghost btn-sm' : 'btn-primary'}`}
            aria-disabled={disabled || submitting || undefined}
            aria-haspopup="dialog"
            aria-label={budget ? `Edit ${budget.categoryName} budget` : undefined}
            onClick={open}
          >
            {!editing && <Plus aria-hidden="true" className="size-4" />}
            {editing ? 'Edit' : 'Set budget'}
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
                  // Keep focus where it is while submitting (see
                  // transaction-dialog for the blur/race reasoning).
                  onMouseDown={(event) => event.preventDefault()}
                >
                  {submitting && (
                    <span
                      className="loading loading-spinner size-4"
                      aria-hidden="true"
                    />
                  )}
                  {editing ? 'Save changes' : 'Save budget'}
                </button>
              )}
            </form.Subscribe>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-base-content/70">
            Monthly limit for <strong>{formatMonthHeading(month)}</strong>
            {editing ? (
              <> — applies to {budget.categoryName}.</>
            ) : (
              <> — one value per category.</>
            )}
          </p>
          {message && (
            <div role="alert" className="alert alert-error text-sm">
              {message}
            </div>
          )}
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <fieldset disabled={submitting} className="min-w-0 space-y-4">
                {!editing && (
                  <form.Field
                    name="categoryId"
                    validators={{
                      onBlur: z.uuid('Choose a category.'),
                    }}
                  >
                    {(field) => {
                      const error =
                        fields.categoryId || fieldError(field.state.meta.errors)
                      return (
                        <div className="space-y-1">
                          <label
                            htmlFor={`${id}-category`}
                            className="block text-sm font-medium"
                          >
                            Category
                          </label>
                          <select
                            id={`${id}-category`}
                            className="select w-full min-w-0"
                            value={field.state.value}
                            aria-invalid={!!error}
                            aria-describedby={
                              error ? `${id}-category-error` : undefined
                            }
                            onBlur={field.handleBlur}
                            onChange={(event) => {
                              clearField('categoryId')
                              field.handleChange(event.target.value)
                            }}
                          >
                            <option value="" disabled>
                              Choose an expense category…
                            </option>
                            {categories.map((category) => (
                              <option key={category.id} value={category.id}>
                                {category.name}
                              </option>
                            ))}
                          </select>
                          <ErrorText
                            id={`${id}-category-error`}
                            message={error}
                          />
                        </div>
                      )
                    }}
                  </form.Field>
                )}

                <form.Field
                  name="amount"
                  validators={{
                    onBlur: setBudgetInput.shape.amount.in,
                  }}
                >
                  {(field) => {
                    const error =
                      fields.amount || fieldError(field.state.meta.errors)
                    let preview: string | undefined
                    try {
                      preview = formatMoney(
                        parseAmount(field.state.value),
                        budget?.currency ?? 'INR',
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
                          Monthly amount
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
                            placeholder="e.g. 5,000"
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
                            Sets a limit of{' '}
                            <Money value={preview} className="font-medium" />{' '}
                            per month
                          </p>
                        )}
                        <ErrorText id={`${id}-amount-error`} message={error} />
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
