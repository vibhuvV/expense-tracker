import { useForm } from '@tanstack/react-form'
import { Pencil, Plus } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { z } from 'zod'

import { Modal } from '../../../components/modal'
import { TooltipButton } from '../../../components/tooltip-button'
import { readNetWorthError } from '../client/request-error'
import {
  accountKindSchema,
  accountTypeSchema,
  createAccountInput,
  type AccountDto,
  type AccountKind,
  type AccountType,
} from '../schema'

/** Human labels for the descriptive account kinds (cards and selects). */
export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  bank: 'Bank',
  cash: 'Cash',
  investments: 'Investments',
  property: 'Property',
  loan: 'Loan',
  card: 'Credit card',
  other: 'Other',
}

/**
 * The dialog validates the RAW draft against the feature contract's own
 * field schemas — one source of truth, no duplicated messages. `notes`
 * uses the contract's input half (`.unwrap().in`: drop the optional
 * wrapper, keep the checks, lose the empty→null transform) so the raw
 * string reaches the server, where the schema trims and stores NULL for ''.
 */
const draftSchema = z.strictObject({
  name: createAccountInput.shape.name,
  type: accountTypeSchema,
  kind: accountKindSchema,
  notes: createAccountInput.shape.notes.unwrap().in,
})

export type AccountDialogPayload =
  | {
      kind: 'create'
      name: string
      type: AccountType
      accountKind: AccountKind
      notes?: string
    }
  | {
      kind: 'edit'
      id: string
      changes: {
        name?: string
        type?: AccountType
        kind?: AccountKind
        notes?: string | null
      }
    }

interface AccountDialogProps {
  /** Present → edit that account; absent → create a new one. */
  account?: AccountDto
  disabled?: boolean
  secondary?: boolean
  onSave: (payload: AccountDialogPayload) => Promise<unknown>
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
 * Create/edit net-worth account dialog (AC10.1): name, asset/liability
 * type, descriptive kind and optional notes. Currency is NOT input —
 * iteration 1 is single-currency (INR), decided by the service. Edits send
 * only the changed fields; `notes: null` clears them, an omitted key keeps
 * them.
 */
export function AccountDialog({
  account,
  disabled,
  secondary,
  onSave,
}: AccountDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const editing = account !== undefined
  const title = editing ? 'Edit account' : 'New account'
  const clearField = (name: string) => {
    if (fields[name]) setFields((previous) => ({ ...previous, [name]: '' }))
    if (message) setMessage(undefined)
  }

  const form = useForm({
    defaultValues: {
      name: account?.name ?? '',
      type: account?.type ?? 'asset',
      kind: account?.kind ?? 'bank',
      notes: account?.notes ?? '',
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
            Extract<AccountDialogPayload, { kind: 'edit' }>['changes']
          > = {}
          if (value.name !== account.name) changes.name = value.name
          if (value.type !== account.type) changes.type = value.type
          if (value.kind !== account.kind) changes.kind = value.kind
          const trimmedNotes = value.notes.trim()
          if (trimmedNotes !== (account.notes ?? '')) {
            changes.notes = trimmedNotes === '' ? null : trimmedNotes
          }
          // A no-op save just closes; otherwise close only after success.
          if (Object.keys(changes).length > 0)
            await onSave({ kind: 'edit', id: account.id, changes })
        } else {
          await onSave({
            kind: 'create',
            name: value.name,
            type: value.type,
            accountKind: value.kind,
            ...(value.notes.trim() !== '' ? { notes: value.notes.trim() } : {}),
          })
        }
        dialog.current?.close()
      } catch (error) {
        const details = await readNetWorthError(
          error,
          'Could not save the account. Try again.',
        )
        const reported = Object.keys(details.fields)
        setFields(details.fields)
        if (
          reported.length === 0 ||
          reported.some(
            (field) => !['name', 'type', 'kind', 'notes'].includes(field),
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
            className={`btn ${editing ? 'btn-square btn-ghost btn-sm' : secondary ? 'btn-outline max-sm:px-2' : 'btn-primary'}`}
            aria-disabled={disabled || submitting || undefined}
            aria-haspopup="dialog"
            aria-label={account ? `Edit ${account.name}` : undefined}
            onClick={open}
          >
            {editing ? (
              <Pencil aria-hidden="true" className="size-4" />
            ) : (
              <>
                <Plus
                  aria-hidden="true"
                  className="size-4 max-[360px]:hidden"
                />
                New account
              </>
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
                  {editing ? 'Save changes' : 'Create account'}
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
              <fieldset disabled={submitting} className="min-w-0 space-y-1">
                <form.Field
                  name="name"
                  validators={{ onBlur: createAccountInput.shape.name }}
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
                          placeholder="e.g. HDFC Savings"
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
                  name="type"
                  validators={{ onBlur: accountTypeSchema }}
                >
                  {(field) => {
                    const error =
                      fields.type || fieldError(field.state.meta.errors)
                    return (
                      <fieldset className="space-y-1">
                        <legend className="text-sm font-medium">Type</legend>
                        <div className="grid grid-cols-2 gap-2">
                          {accountTypeSchema.options.map((option) => (
                            <label
                              key={option}
                              className="flex cursor-pointer items-start gap-2 rounded-field border border-base-300 p-2 text-sm has-checked:border-primary has-checked:bg-primary/5 sm:p-3"
                            >
                              <input
                                type="radio"
                                name={`${id}-type`}
                                value={option}
                                checked={field.state.value === option}
                                onChange={() => {
                                  clearField('type')
                                  field.handleChange(option)
                                }}
                                onBlur={field.handleBlur}
                                className="radio radio-primary radio-sm"
                              />
                              <span className="font-medium">
                                {option === 'asset' ? 'Asset' : 'Liability'}
                                <span className="block text-xs font-normal text-base-content/70">
                                  {option === 'asset'
                                    ? 'What you own'
                                    : 'What you owe'}
                                </span>
                              </span>
                            </label>
                          ))}
                        </div>
                        <ErrorText id={`${id}-type-error`} message={error} />
                      </fieldset>
                    )
                  }}
                </form.Field>

                <form.Field
                  name="kind"
                  validators={{ onBlur: accountKindSchema }}
                >
                  {(field) => {
                    const error =
                      fields.kind || fieldError(field.state.meta.errors)
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-kind`}
                          className="block text-sm font-medium"
                        >
                          Kind
                        </label>
                        <select
                          id={`${id}-kind`}
                          className="select w-full"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error ? `${id}-kind-error` : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            clearField('kind')
                            field.handleChange(
                              event.target.value as AccountKind,
                            )
                          }}
                        >
                          {accountKindSchema.options.map((option) => (
                            <option key={option} value={option}>
                              {ACCOUNT_KIND_LABELS[option]}
                            </option>
                          ))}
                        </select>
                        <ErrorText id={`${id}-kind-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field
                  name="notes"
                  validators={{ onBlur: draftSchema.shape.notes }}
                >
                  {(field) => {
                    const error =
                      fields.notes || fieldError(field.state.meta.errors)
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-notes`}
                          className="block text-sm font-medium"
                        >
                          Notes (optional)
                        </label>
                        <textarea
                          id={`${id}-notes`}
                          className="textarea w-full"
                          rows={2}
                          maxLength={500}
                          placeholder="e.g. Joint account"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error ? `${id}-notes-error` : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            clearField('notes')
                            field.handleChange(event.target.value)
                          }}
                        />
                        <ErrorText id={`${id}-notes-error`} message={error} />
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
