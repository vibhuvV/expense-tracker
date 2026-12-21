import { useForm } from '@tanstack/react-form'
import { Pencil, Plus } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { z } from 'zod'

import { Modal } from '../../../components/modal'
import { TooltipButton } from '../../../components/tooltip-button'
import { CategorySymbol } from './category-symbol'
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

const editableFields = ['name', 'color', 'icon', 'isFixed', 'isInvestment']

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
  // The slot always keeps its line height and eases the text in
  // (field-msg-fade), matching the other form dialogs: showing or clearing a
  // message never shifts the fields below it.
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
    isInvestment: category?.isInvestment ?? false,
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
            Pick<
              CreateCategoryInput,
              'name' | 'color' | 'icon' | 'isFixed' | 'isInvestment'
            >
          > = {}
          if (value.name !== category.name) changes.name = value.name
          if (value.color !== currentColor) changes.color = value.color
          if (value.icon !== savedIcon) changes.icon = value.icon
          if (value.isFixed !== category.isFixed)
            changes.isFixed = value.isFixed
          if (value.isInvestment !== category.isInvestment)
            changes.isInvestment = value.isInvestment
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
          kind === 'expense' ? editableFields : editableFields.slice(0, 3)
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
          <TooltipButton
            ref={trigger}
            type="button"
            className={
              editing
                ? 'btn btn-square btn-ghost size-10 @lg:size-9'
                : 'btn btn-primary'
            }
            aria-disabled={disabled || submitting || undefined}
            aria-haspopup="dialog"
            aria-label={category ? `Edit ${category.name}` : undefined}
            onClick={open}
          >
            {editing ? (
              <Pencil aria-hidden="true" className="size-4" />
            ) : (
              <>
                <Plus aria-hidden="true" className="size-4" />
                {title}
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
          </>
        }
      >
        <div className="space-y-3">
          <form.Subscribe selector={(state) => state.values}>
            {({ name, icon, color, isFixed }) => (
              <div
                role="group"
                aria-label="Category preview"
                className="flex items-center gap-3 rounded-field bg-base-200/60 p-3"
              >
                <CategorySymbol icon={icon} color={color} />
                <div className="min-w-0">
                  <p className="font-semibold wrap-anywhere">
                    {name.trim() || 'New category'}
                  </p>
                  <p className="text-xs text-base-content/70">
                    {kind === 'income'
                      ? 'Income'
                      : isFixed
                        ? 'Fixed expense'
                        : 'Variable expense'}
                  </p>
                </div>
              </div>
            )}
          </form.Subscribe>
          {message && (
            <div role="alert" className="alert alert-error text-sm">
              {message}
            </div>
          )}
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <fieldset disabled={submitting} className="min-w-0 space-y-1">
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
                          <span
                            aria-hidden="true"
                            className="ml-2 text-xs font-normal text-base-content/70"
                          >
                            {
                              colors.find(
                                ({ value }) => value === field.state.value,
                              )?.label
                            }
                          </span>
                        </legend>
                        <div className="grid grid-cols-6 gap-y-1">
                          {colors.map(({ value, label }) => (
                            <label
                              key={value}
                              title={label}
                              className="grid min-h-10 cursor-pointer place-items-center"
                            >
                              <input
                                type="radio"
                                className="size-6 cursor-pointer appearance-none rounded-full ring-1 ring-base-content/20 ring-offset-base-100 checked:ring-2 checked:ring-primary checked:ring-offset-3 hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-6 focus-visible:outline-primary forced-colors:appearance-auto"
                                style={{ backgroundColor: value }}
                                name={`${id}-color`}
                                value={value}
                                checked={field.state.value === value}
                                aria-invalid={!!error}
                                onChange={() => {
                                  clearField('color')
                                  field.handleChange(value)
                                }}
                              />
                              <span className="sr-only">{label}</span>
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
                        <ErrorText id={`${id}-icon-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                {kind === 'expense' &&
                  (['isFixed', 'isInvestment'] as const).map((name) => (
                    <form.Field key={name} name={name}>
                      {(field) => {
                        const error =
                          fields[name] || fieldError(field.state.meta.errors)
                        return (
                          <div className="space-y-1">
                            <label className="flex min-h-10 cursor-pointer items-center justify-between gap-2 text-sm font-medium">
                              <input
                                type="checkbox"
                                className="toggle toggle-primary toggle-sm order-last"
                                checked={field.state.value}
                                aria-invalid={!!error}
                                aria-describedby={
                                  error ? `${id}-${name}-error` : undefined
                                }
                                onChange={(event) => {
                                  clearField(name)
                                  field.handleChange(event.target.checked)
                                }}
                              />
                              {name === 'isFixed'
                                ? 'Fixed expense'
                                : 'Investment expense'}
                            </label>
                            {name === 'isInvestment' && (
                              <p className="text-xs text-base-content/70">
                                With separate investment reporting enabled, this
                                sets the default for new entries and future
                                recurring payments. Review past entries in
                                Settings.
                              </p>
                            )}
                            <ErrorText
                              id={`${id}-${name}-error`}
                              message={error}
                            />
                          </div>
                        )
                      }}
                    </form.Field>
                  ))}
              </fieldset>
            )}
          </form.Subscribe>
        </div>
      </Modal>
    </>
  )
}
