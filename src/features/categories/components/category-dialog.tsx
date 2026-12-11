import { useForm } from '@tanstack/react-form'
import { Plus, Tag } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { z } from 'zod'

import {
  getCategoryIcon,
  categoryColors,
  categoryIconOptions,
} from '../client/appearance'
import { readCategoryError } from '../client/request-error'
import {
  categoryDraftInput,
  createCategoryInput,
  type CategoryDto,
  type CategoryKind,
  type CreateCategoryInput,
} from '../schema'

interface CategoryDialogProps {
  kind: CategoryKind
  category?: CategoryDto
  disabled?: boolean
  /** Create receives the full draft; edit receives only the changed fields. */
  onSave: (
    value: CreateCategoryInput | Partial<CreateCategoryInput>,
  ) => void | Promise<void>
}

const editableFields = ['name', 'color', 'icon', 'isFixed']

function fieldError(errors: readonly unknown[]) {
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
  return message ? (
    <p id={id} role="alert" className="text-sm text-error">
      {message}
    </p>
  ) : null
}

export function CategoryDialog({
  kind,
  category,
  disabled,
  onSave,
}: CategoryDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const editing = category !== undefined
  const title = editing ? 'Edit category' : 'Add category'
  const currentColor = category?.color.toLowerCase()
  const colors =
    currentColor &&
    !categoryColors.some((color) => color.value === currentColor)
      ? [...categoryColors, { value: currentColor, label: 'Saved color' }]
      : categoryColors
  const savedIcon = category?.icon
  const showSavedIcon = savedIcon && !getCategoryIcon(savedIcon)
  const clearField = (name: string) => {
    if (fields[name]) setFields((previous) => ({ ...previous, [name]: '' }))
    if (message) setMessage(undefined)
  }

  const defaultValues: z.input<typeof createCategoryInput> = {
    kind,
    name: category?.name ?? '',
    color: currentColor ?? '#3b82f6',
    icon: savedIcon ?? 'tag',
    isFixed: category?.isFixed ?? false,
  }
  const form = useForm({
    defaultValues,
    validators: {
      // Edits validate the changed-fields PATCH (updateCategoryInput), not the
      // create draft: a saved appearance outside the picker (or a recolor
      // saved in another tab) is never rewritten by this dialog. The shared
      // shape keeps TanStack Form's Standard Schema typing happy.
      onSubmit: categoryDraftInput,
    },
    onSubmit: async ({ value }) => {
      setMessage(undefined)
      setFields({})
      try {
        if (editing) {
          const changes: Partial<
            Pick<CreateCategoryInput, 'name' | 'color' | 'icon' | 'isFixed'>
          > = {}
          if (value.name !== category.name) changes.name = value.name
          if (value.color !== currentColor) changes.color = value.color
          if (value.icon !== savedIcon) changes.icon = value.icon
          if (value.isFixed !== category.isFixed)
            changes.isFixed = value.isFixed
          // A no-op save just closes; otherwise close only after success.
          if (Object.keys(changes).length > 0) await onSave(changes)
        } else {
          // Standard Schema validates the draft; parsing applies the transforms.
          await onSave(createCategoryInput.parse(value))
        }
        dialog.current?.close()
      } catch (error) {
        const details = await readCategoryError(
          error,
          'Could not save the category. Try again.',
        )
        const visibleFields =
          kind === 'expense' ? editableFields : editableFields.slice(0, -1)
        const reported = Object.keys(details.fields)
        setFields(details.fields)
        if (
          reported.length === 0 ||
          reported.some((field) => !visibleFields.includes(field))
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
          <button
            ref={trigger}
            type="button"
            className={`btn ${editing ? 'btn-sm btn-ghost' : 'btn-primary'}`}
            aria-disabled={disabled || submitting || undefined}
            aria-haspopup="dialog"
            aria-label={category ? `Edit ${category.name}` : undefined}
            onClick={open}
          >
            {!editing && <Plus aria-hidden="true" className="size-4" />}
            {editing ? 'Edit' : title}
          </button>
        )}
      </form.Subscribe>
      <dialog
        ref={dialog}
        className="modal"
        aria-labelledby={`${id}-title`}
        onClose={() => trigger.current?.focus()}
      >
        <div className="modal-box">
          <h2 id={`${id}-title`} className="text-lg font-semibold">
            {title}
          </h2>
          <p className="mt-1 text-sm capitalize text-base-content/70">
            {kind} category
          </p>
          <form
            className="mt-4 space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              void form.handleSubmit()
            }}
          >
            {message && (
              <div role="alert" className="alert alert-error text-sm">
                {message}
              </div>
            )}
            <form.Subscribe selector={(state) => state.isSubmitting}>
              {(submitting) => (
                <fieldset disabled={submitting} className="min-w-0 space-y-4">
                  <form.Field name="name">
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
                            value={field.state.value}
                            onChange={(event) => {
                              clearField('name')
                              field.handleChange(event.target.value)
                            }}
                            onBlur={field.handleBlur}
                            aria-invalid={!!error}
                            aria-describedby={
                              error ? `${id}-name-error` : undefined
                            }
                          />
                          <ErrorText id={`${id}-name-error`} message={error} />
                        </div>
                      )
                    }}
                  </form.Field>

                  <form.Field name="color">
                    {(field) => {
                      const error =
                        fields.color || fieldError(field.state.meta.errors)
                      return (
                        <fieldset
                          aria-describedby={
                            error ? `${id}-color-error` : undefined
                          }
                        >
                          <legend className="mb-1 text-sm font-medium">
                            Color
                          </legend>
                          <div className="grid grid-cols-3 gap-1 sm:grid-cols-4">
                            {colors.map(({ value, label }) => (
                              <label
                                key={value}
                                className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-field p-1 text-xs hover:bg-base-200"
                              >
                                <input
                                  type="radio"
                                  className="radio radio-xs"
                                  name={`${id}-color`}
                                  value={value}
                                  checked={field.state.value === value}
                                  aria-invalid={!!error}
                                  onChange={() => {
                                    clearField('color')
                                    field.handleChange(value)
                                  }}
                                />
                                <span
                                  style={{ backgroundColor: value }}
                                  aria-hidden="true"
                                  className="size-3 shrink-0 rounded-full ring-1 ring-base-content/30"
                                />
                                {label}
                              </label>
                            ))}
                          </div>
                          <ErrorText id={`${id}-color-error`} message={error} />
                        </fieldset>
                      )
                    }}
                  </form.Field>

                  <form.Field name="icon">
                    {(field) => {
                      const Icon =
                        getCategoryIcon(field.state.value)?.Icon ?? Tag
                      const error =
                        fields.icon || fieldError(field.state.meta.errors)
                      return (
                        <div className="space-y-1">
                          <label
                            htmlFor={`${id}-icon`}
                            className="block text-sm font-medium"
                          >
                            Icon
                          </label>
                          <div className="flex items-center gap-2">
                            <Icon
                              aria-hidden="true"
                              className="size-5 shrink-0"
                            />
                            <select
                              id={`${id}-icon`}
                              className="select w-full min-w-0"
                              value={field.state.value}
                              aria-invalid={!!error}
                              aria-describedby={
                                error ? `${id}-icon-error` : undefined
                              }
                              onChange={(event) => {
                                clearField('icon')
                                field.handleChange(event.target.value)
                              }}
                            >
                              {showSavedIcon && (
                                <option value={savedIcon}>
                                  Saved icon ({savedIcon})
                                </option>
                              )}
                              {categoryIconOptions.map(({ name, label }) => (
                                <option key={name} value={name}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <ErrorText id={`${id}-icon-error`} message={error} />
                        </div>
                      )
                    }}
                  </form.Field>

                  {kind === 'expense' && (
                    <form.Field name="isFixed">
                      {(field) => {
                        const error =
                          fields.isFixed || fieldError(field.state.meta.errors)
                        return (
                          <div className="space-y-1">
                            <label className="flex min-h-9 w-fit cursor-pointer items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                className="toggle toggle-sm"
                                checked={field.state.value}
                                aria-invalid={!!error}
                                aria-describedby={
                                  error ? `${id}-fixed-error` : undefined
                                }
                                onChange={(event) => {
                                  clearField('isFixed')
                                  field.handleChange(event.target.checked)
                                }}
                              />
                              Fixed expense
                            </label>
                            <ErrorText
                              id={`${id}-fixed-error`}
                              message={error}
                            />
                          </div>
                        )
                      }}
                    </form.Field>
                  )}
                </fieldset>
              )}
            </form.Subscribe>
            <div className="modal-action mt-0 flex-wrap">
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
                  >
                    {submitting && (
                      <span
                        className="loading loading-spinner size-4"
                        aria-hidden="true"
                      />
                    )}
                    {editing ? 'Save changes' : 'Add category'}
                  </button>
                )}
              </form.Subscribe>
            </div>
          </form>
        </div>
      </dialog>
    </>
  )
}
