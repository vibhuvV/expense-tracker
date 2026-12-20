import { useForm } from '@tanstack/react-form'
import { Pencil, Plus } from 'lucide-react'
import { useId, useRef, useState, type HTMLInputTypeAttribute } from 'react'
import { z } from 'zod'

import { DatePicker } from '../../../components/date-picker'
import { Modal } from '../../../components/modal'
import { TooltipButton } from '../../../components/tooltip-button'
import { formatMinorAsDecimal } from '../../../lib/money'
import { readTransactionError } from '../../transactions/client/request-error'
import {
  createPaymentCardInput,
  type updatePaymentCardInput,
  type PaymentCardDto,
} from '../schema'

const draftFields = z.object({
  name: z.string(),
  issuer: z.string(),
  nickname: z.string(),
  lastFour: z.string(),
  openingDate: z.string(),
  openingAmount: z.string(),
  creditLimit: z.string(),
  statementDay: z.string(),
  dueDay: z.string(),
})
type CardDraft = z.infer<typeof draftFields>

const optionalText = (value: string) => (value.trim() === '' ? null : value)
const optionalDay = (value: string) => (value === '' ? null : Number(value))

function createInput(draft: CardDraft): z.input<typeof createPaymentCardInput> {
  return {
    ...draft,
    issuer: optionalText(draft.issuer),
    nickname: optionalText(draft.nickname),
    lastFour: optionalText(draft.lastFour),
    creditLimit: optionalText(draft.creditLimit),
    statementDay: optionalDay(draft.statementDay),
    dueDay: optionalDay(draft.dueDay),
  }
}

const draftSchema = draftFields
  .transform(createInput)
  .pipe(createPaymentCardInput)

function cardDraft(card: PaymentCardDto | undefined, today: string): CardDraft {
  return {
    name: card?.name ?? '',
    issuer: card?.issuer ?? '',
    nickname: card?.nickname ?? '',
    lastFour: card?.lastFour ?? '',
    openingDate: card?.openingDate ?? today,
    openingAmount: card ? formatMinorAsDecimal(card.openingAmountMinor) : '',
    creditLimit:
      card?.creditLimitMinor == null
        ? ''
        : formatMinorAsDecimal(card.creditLimitMinor),
    statementDay: card?.statementDay?.toString() ?? '',
    dueDay: card?.dueDay?.toString() ?? '',
  }
}

type CreateInput = z.input<typeof createPaymentCardInput>
type UpdateInput = z.input<typeof updatePaymentCardInput>

function updateInput(
  draft: CardDraft,
  card: PaymentCardDto,
): UpdateInput | undefined {
  const input = createInput(draft)
  const parsed = createPaymentCardInput.parse(input)
  const changes: Omit<UpdateInput, 'id' | 'expectedRevision'> = {}
  if (parsed.name !== card.name) changes.name = input.name
  if (parsed.issuer !== card.issuer) changes.issuer = input.issuer
  if (parsed.nickname !== card.nickname) changes.nickname = input.nickname
  if (parsed.lastFour !== card.lastFour) changes.lastFour = input.lastFour
  if (parsed.openingDate !== card.openingDate)
    changes.openingDate = input.openingDate
  if (parsed.openingAmount !== card.openingAmountMinor)
    changes.openingAmount = input.openingAmount
  if (parsed.creditLimit !== card.creditLimitMinor)
    changes.creditLimit = input.creditLimit
  if (parsed.statementDay !== card.statementDay)
    changes.statementDay = input.statementDay
  if (parsed.dueDay !== card.dueDay) changes.dueDay = input.dueDay
  if (Object.keys(changes).length === 0) return undefined
  return { id: card.id, expectedRevision: card.revision, ...changes }
}

export type CardSave =
  | { kind: 'create'; input: CreateInput }
  | { kind: 'update'; input: UpdateInput }

type TextField = {
  name: Exclude<keyof CardDraft, 'openingDate'>
  label: string
  type?: HTMLInputTypeAttribute
  inputMode?: 'numeric' | 'decimal'
  maxLength?: number
  hint?: string
}

const details: TextField[] = [
  { name: 'issuer', label: 'Issuer (optional)', maxLength: 60 },
  { name: 'nickname', label: 'Nickname (optional)', maxLength: 60 },
  {
    name: 'lastFour',
    label: 'Last four digits (optional)',
    inputMode: 'numeric',
    maxLength: 4,
  },
  {
    name: 'creditLimit',
    label: 'Credit limit in INR (optional)',
    inputMode: 'decimal',
  },
  {
    name: 'statementDay',
    label: 'Statement day (optional)',
    type: 'number',
    hint: 'Day of the month, 1–31.',
  },
  {
    name: 'dueDay',
    label: 'Payment due day (optional)',
    type: 'number',
    hint: 'Day of the month, 1–31.',
  },
]

function firstError(errors: readonly unknown[]) {
  const error = errors[0]
  return typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : undefined
}

export function CardDialog({
  card,
  today,
  onSave,
}: {
  card?: PaymentCardDto
  today: string
  onSave: (save: CardSave) => Promise<void>
}) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const openedCard = useRef(card)
  const [requestError, setRequestError] = useState<string>()
  const [initialDraft] = useState(() => cardDraft(card, today))
  const form = useForm({
    defaultValues: initialDraft,
    canSubmitWhenInvalid: true,
    validators: { onSubmit: draftSchema },
    onSubmit: async ({ value }) => {
      setRequestError(undefined)
      try {
        const snapshot = openedCard.current
        if (snapshot) {
          const input = updateInput(value, snapshot)
          if (input) await onSave({ kind: 'update', input })
        } else {
          await onSave({ kind: 'create', input: createInput(value) })
        }
        dialog.current?.close()
      } catch (error) {
        const { message } = await readTransactionError(
          error,
          'Could not save the card. Try again.',
        )
        setRequestError(message)
      }
    },
  })

  function textField({
    name,
    label,
    type = 'text',
    inputMode,
    hint,
    maxLength,
  }: TextField) {
    const inputId = `${id}-${name}`
    return (
      <form.Field key={name} name={name}>
        {(field) => {
          const error = firstError(field.state.meta.errors)
          const description = [
            hint && `${inputId}-hint`,
            error && `${inputId}-error`,
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <div className="min-w-0 space-y-1">
              <label htmlFor={inputId} className="block text-sm font-medium">
                {label}
              </label>
              <input
                id={inputId}
                ref={name === 'name' ? nameInput : undefined}
                type={type}
                inputMode={inputMode}
                maxLength={maxLength}
                min={type === 'number' ? 1 : undefined}
                max={type === 'number' ? 31 : undefined}
                className="input w-full min-w-0"
                autoComplete="off"
                aria-invalid={!!error}
                aria-describedby={description || undefined}
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
              />
              {hint && (
                <p
                  id={`${inputId}-hint`}
                  className="text-xs text-base-content/70"
                >
                  {hint}
                </p>
              )}
              {error && (
                <p
                  id={`${inputId}-error`}
                  role="alert"
                  className="text-sm text-error"
                >
                  {error}
                </p>
              )}
            </div>
          )
        }}
      </form.Field>
    )
  }

  return (
    <>
      <TooltipButton
        ref={trigger}
        type="button"
        aria-label={card ? `Edit ${card.name}` : undefined}
        aria-haspopup="dialog"
        className={`btn btn-sm ${card ? 'btn-square btn-ghost' : 'btn-primary'}`}
        onClick={() => {
          if (form.state.isSubmitting) return
          openedCard.current = card
          form.reset(cardDraft(card, today))
          setRequestError(undefined)
          dialog.current?.showModal()
          nameInput.current?.focus()
        }}
      >
        {card ? (
          <Pencil aria-hidden="true" className="size-4" />
        ) : (
          <>
            <Plus aria-hidden="true" className="size-4" /> Add credit card
          </>
        )}
      </TooltipButton>
      <Modal
        dialogRef={dialog}
        title={card ? 'Edit credit card' : 'Add credit card'}
        boxClassName="max-w-xl"
        closeOnBackdrop={false}
        onClose={() => trigger.current?.focus()}
        form={{
          noValidate: true,
          onSubmit: (event) => {
            event.preventDefault()
            void form.handleSubmit()
          },
        }}
        footer={
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={submitting}
                  onClick={() => dialog.current?.close()}
                >
                  Cancel
                </button>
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
                  Save card
                </button>
              </>
            )}
          </form.Subscribe>
        }
      >
        {requestError && (
          <div role="alert" className="alert alert-error mb-3 text-sm">
            {requestError}
          </div>
        )}
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <fieldset disabled={submitting} className="min-w-0 space-y-4">
              {textField({ name: 'name', label: 'Card name', maxLength: 60 })}
              <fieldset className="min-w-0 space-y-2 rounded-box border border-base-300 p-3">
                <legend className="px-1 text-sm font-medium">
                  Opening balance
                </legend>
                {card && (
                  <p className="rounded-field border border-warning/30 bg-warning/10 p-2 text-sm">
                    Changing the opening date or amount recalculates this card’s
                    outstanding balance. Activity on or after the opening date
                    affects the balance.
                  </p>
                )}
                <form.Field name="openingDate">
                  {(field) => {
                    const error = firstError(field.state.meta.errors)
                    return (
                      <>
                        <DatePicker
                          id={`${id}-opening-date`}
                          label="Opening date"
                          value={field.state.value}
                          today={today}
                          onChange={field.handleChange}
                          onBlur={field.handleBlur}
                          disabled={submitting}
                          describedBy={
                            error ? `${id}-opening-date-error` : undefined
                          }
                        />
                        {error && (
                          <p
                            id={`${id}-opening-date-error`}
                            role="alert"
                            className="text-sm text-error"
                          >
                            {error}
                          </p>
                        )}
                      </>
                    )
                  }}
                </form.Field>
                {textField({
                  name: 'openingAmount',
                  label: 'Opening amount owed in INR',
                  hint: 'Enter the amount before activity on the opening date. Use 0 for no debt or a minus sign for a credit.',
                })}
              </fieldset>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {details.map(textField)}
              </div>
              <p className="text-xs text-base-content/70">
                Enter only the last four digits. Keep card credentials private.
              </p>
            </fieldset>
          )}
        </form.Subscribe>
      </Modal>
    </>
  )
}
