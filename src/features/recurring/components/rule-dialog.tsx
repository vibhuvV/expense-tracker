import { useInvestmentReporting } from '../../../hooks/use-investment-reporting'
import { InvestmentBadge } from '../../../components/investment-badge'
import {
  forwardRef,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useForm } from '@tanstack/react-form'
import { z } from 'zod'

import { useInfiniteQuery } from '@tanstack/react-query'
import { paymentCardsQueryOptions } from '../../payment-cards/client/queries'
import type { CategoryDto } from '../../categories/schema'
import { DatePicker } from '../../../components/date-picker'
import { Modal } from '../../../components/modal'
import { rawTextInput } from '../../../components/raw-text'
import {
  buildCreatePayload,
  buildUpdatePayload,
  createDraftValues,
  editDraftValues,
  FREQUENCY_LABELS,
  type CreateRulePayload,
  type RuleFormValues,
  type UpdateRulePayload,
} from '../client/rule-draft'
import { readRecurringError } from '../client/request-error'
import {
  createRuleInput,
  type RecurringRuleDto,
  type RecurringRuleKind,
  type RuleDraft,
} from '../schema'
import { RECURRING_FREQUENCIES } from '../contracts'
import { createTransactionInput } from '../../transactions/schema'

const KIND_OPTIONS: readonly RecurringRuleKind[] = ['expense', 'income']
const VISIBLE_FIELDS = [
  'title',
  'amount',
  'categoryId',
  'cardId',
  'frequency',
  'startDate',
  'endDate',
  'notes',
]

/**
 * The dialog validates the RAW draft (the amount is still the user's
 * string) — the same pattern as the transaction dialog. The amount schema
 * is the transactions contract's own validation half, so both forms share
 * one set of messages and one parseAmount; the rule service re-checks the
 * integer-paise invariants it receives. The end date is '' when unset; a
 * superRefine keeps the validator's input shape as plain strings (a
 * preprocess would widen it to unknown, which TanStack Form rejects).
 */
const endDateSchema = z.string().superRefine((value, ctx) => {
  if (value === '') return
  const result = createRuleInput.shape.endDate.unwrap().safeParse(value)
  if (!result.success) {
    for (const issue of result.error.issues) {
      ctx.addIssue({ code: 'custom', message: issue.message })
    }
  }
})

/**
 * Plain checks (no `.trim()` transform — validators whose parse changes the
 * value let TanStack Form rewrite form state, per the transaction dialog).
 * A whitespace-only title passes here and is rejected by the server, which
 * owns the trim; its message lands under the field.
 */
const titleSchema = z
  .string()
  .min(1, 'Enter a title.')
  .max(120, 'Use 120 characters or fewer.')

const draftSchema = z
  .strictObject({
    title: titleSchema,
    amount: rawTextInput(createTransactionInput.shape.amount),
    categoryId: createRuleInput.shape.categoryId,
    cardId: z.union([z.literal(''), z.uuid()]),
    frequency: createRuleInput.shape.frequency,
    startDate: createRuleInput.shape.startDate.unwrap(),
    endDate: endDateSchema,
    notes: createRuleInput.shape.notes.unwrap().in,
  })
  .superRefine((data, ctx) => {
    // Same message as createRuleInput's own cross-field check — duplicated
    // here because the raw-draft shape differs from the wire input.
    if (data.endDate !== '' && data.endDate < data.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'The end date must be on or after the start date.',
      })
    }
  })

interface RuleDialogProps {
  userId?: string
  /** The server-provided "today" — the start-date default (AC5.1). */
  today: string
  /**
   * The user's ACTIVE categories per kind (the page owns the query — this
   * component stays a pure view). Archived categories never appear.
   */
  categories: Record<RecurringRuleKind, CategoryDto[]>
  categoriesPending?: boolean
  categoriesError?: string
  onCategoriesRetry?: () => void
  onOpenChange?: (open: boolean) => void
  onCreate: (value: CreateRulePayload) => Promise<void>
  /**
   * Receives the changed-fields diff (null = no-op save never calls this).
   * Only pages that open the dialog for editing supply it.
   */
  onUpdate?: (changes: UpdateRulePayload) => Promise<void>
}

export interface RuleDialogHandle {
  /** Opens blank, or prefilled from a "Make recurring" draft (AC5.9). */
  openCreate: (draft?: RuleDraft) => void
  openEdit: (rule: RecurringRuleDto) => void
}

/** Extracts a readable message from TanStack Form's error entries. */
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
  // (field-msg-fade): a popped-in error paragraph would re-centre the modal
  // and shift every field mid-interaction.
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

function RuleCardPicker({
  userId,
  id,
  currency,
  value,
  error,
  onChange,
}: {
  userId: string
  id: string
  currency: string
  value: string
  error?: string
  onChange: (value: string) => void
}) {
  const cardQuery = useInfiniteQuery(paymentCardsQueryOptions(userId))
  if (cardQuery.data?.pages[0]?.entryEnabled === false) return null
  const cards = (
    cardQuery.data?.pages.flatMap((entry) => entry.items) ?? []
  ).filter((card) => card.currency === currency)
  return (
    <div className="space-y-1">
      <label htmlFor={`${id}-card`} className="block text-sm font-medium">
        Payment method
      </label>
      <select
        id={`${id}-card`}
        className="select w-full"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={error ? `${id}-card-error` : undefined}
        aria-invalid={!!error}
      >
        <option value="">Cash &amp; Bank</option>
        {value && !cards.some((card) => card.id === value) && (
          <option value={value} disabled>
            Current card
          </option>
        )}
        {cards.map((card) => (
          <option key={card.id} value={card.id}>
            {card.name}
          </option>
        ))}
      </select>
      {cardQuery.isPending && (
        <p role="status" className="text-sm">
          Loading cards…
        </p>
      )}
      {cardQuery.isError && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void cardQuery.refetch()}
        >
          Retry loading cards
        </button>
      )}
      {cardQuery.hasNextPage && (
        <button
          type="button"
          className="btn btn-sm"
          disabled={cardQuery.isFetching}
          onClick={() => void cardQuery.fetchNextPage()}
        >
          Load more cards
        </button>
      )}
      <ErrorText id={`${id}-card-error`} message={error} />
    </div>
  )
}

type Mode = 'closed' | 'create' | 'edit'

/**
 * Add/edit recurring-rule dialog (AC5.1, AC5.6, AC5.7, AC5.9). The page
 * opens it imperatively (row actions) or from a deep link's query result
 * (?draft=, ?rule=) — an effect-opened modal breaks trusted native-radio
 * clicks in Chromium, so the kind toggle uses aria-pressed buttons instead.
 * The native <dialog> provides the focus trap and Escape-to-close; focus
 * returns to the opener. The amount travels as the RAW user string — the
 * one parseAmount happens at submit, the server re-checks the paise.
 */
export const RuleDialog = forwardRef<RuleDialogHandle, RuleDialogProps>(
  function RuleDialogBase(
    {
      today,
      userId,
      categories,
      categoriesPending = false,
      categoriesError,
      onCategoriesRetry,
      onOpenChange,
      onCreate,
      onUpdate,
    },
    ref,
  ) {
    const id = useId()
    const investmentReporting = useInvestmentReporting()
    const dialogRef = useRef<HTMLDialogElement>(null)
    const amountRef = useRef<HTMLInputElement>(null)
    const [mode, setMode] = useState<Mode>('closed')
    const [editTarget, setEditTarget] = useState<RecurringRuleDto | null>(null)
    const [prefillDraft, setPrefillDraft] = useState<RuleDraft | undefined>()
    const [message, setMessage] = useState<string>()
    const [fields, setFields] = useState<Record<string, string>>({})
    const [kind, setKind] = useState<RecurringRuleKind>('expense')
    const editing = mode === 'edit'
    const initialDraft = useMemo<RuleFormValues>(
      () =>
        editTarget
          ? editDraftValues(editTarget)
          : createDraftValues(prefillDraft, today),
      [editTarget, prefillDraft, today],
    )

    const form = useForm({
      defaultValues: initialDraft,
      // A submit click must always revalidate fresh: a field-level onBlur
      // validation can latch a stale error (the field's derived value briefly
      // trails a just-committed change), which would flip canSubmit false and
      // make TanStack's handleSubmit early-return on the FIRST attempt — the
      // submit silently does nothing. With this, every click runs the full
      // validation; onSubmit still only fires when the draft is valid.
      canSubmitWhenInvalid: true,
      validators: {
        // Validates the RAW draft minus kind (kind lives in dialog state);
        // parsing happens at submit, where the transform runs exactly once.
        onSubmit: draftSchema,
      },
      onSubmit: async ({ value }) => {
        setMessage(undefined)
        setFields({})
        try {
          if (editing && editTarget) {
            if (!onUpdate) {
              setMessage('Saving is unavailable right now.')
              return
            }
            const changes = buildUpdatePayload(editTarget, value)
            // A no-op save just closes (transactions precedent).
            if (changes) await onUpdate(changes)
          } else {
            await onCreate(buildCreatePayload(value, kind))
          }
          dialogRef.current?.close()
        } catch (error) {
          const details = await readRecurringError(
            error,
            'Could not save the rule. Try again.',
          )
          const mapped = { ...details.fields }
          // The contract names the paise field amountMinor; the form calls
          // it amount — map so the server message lands under the input.
          if (mapped.amountMinor) {
            mapped.amount = mapped.amountMinor
            delete mapped.amountMinor
          }
          const reported = Object.keys(mapped)
          setFields(mapped)
          if (
            reported.length === 0 ||
            reported.some((field) => !VISIBLE_FIELDS.includes(field))
          ) {
            setMessage(details.message)
          }
          if (mapped.amount) {
            requestAnimationFrame(() => {
              if (dialogRef.current?.open) amountRef.current?.focus()
            })
          }
        }
      },
    })
    const categoryList = categories[kind]

    const clearField = (name: string) => {
      if (fields[name]) setFields((previous) => ({ ...previous, [name]: '' }))
      if (message) setMessage(undefined)
    }

    // MUST stay synchronous so callers can invoke it from their own event
    // handlers (the transaction dialog documents the Chromium radio quirk).
    const openDialog = (options: {
      editTarget: RecurringRuleDto | null
      prefillDraft?: RuleDraft
    }) => {
      form.reset(
        options.editTarget
          ? editDraftValues(options.editTarget)
          : createDraftValues(options.prefillDraft, today),
      )
      setKind(
        options.editTarget?.kind ?? options.prefillDraft?.kind ?? 'expense',
      )
      setFields({})
      setMessage(undefined)
      setEditTarget(options.editTarget)
      setPrefillDraft(options.prefillDraft)
      setMode(options.editTarget ? 'edit' : 'create')
      onOpenChange?.(true)
      dialogRef.current?.showModal()
      // Amount first: type the amount, pick a category, Enter saves.
      requestAnimationFrame(() => amountRef.current?.focus())
    }

    useImperativeHandle(
      ref,
      () => ({
        openCreate(draft?: RuleDraft) {
          openDialog({ editTarget: null, prefillDraft: draft })
        },
        openEdit(rule) {
          openDialog({ editTarget: rule })
        },
      }),
      // openDialog closes over stable setters and the props below.
      [form, today, onOpenChange],
    )

    const close = () => dialogRef.current?.close()

    const handleNativeClose = () => {
      // Fires for Escape, Cancel and programmatic close — one cleanup path.
      setMode('closed')
      setEditTarget(null)
      setPrefillDraft(undefined)
      onOpenChange?.(false)
    }

    return (
      <Modal
        dialogRef={dialogRef}
        title={editing ? 'Edit rule' : 'New recurring rule'}
        className="modal-bottom sm:modal-middle"
        onClose={handleNativeClose}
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
            <button type="button" className="btn btn-ghost" onClick={close}>
              Cancel
            </button>
            <form.Subscribe selector={(state) => state.isSubmitting}>
              {(submitting) => (
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submitting}
                  // Keep focus where it is while submitting: a blur here
                  // would run the focused field's onBlur validation in the
                  // same tick as the submit validation, and TanStack drops
                  // the other fields' submit errors when they race.
                  onMouseDown={(event) => event.preventDefault()}
                >
                  {submitting && (
                    <span
                      className="loading loading-spinner size-4"
                      aria-hidden="true"
                    />
                  )}
                  {editing ? 'Save changes' : 'Create rule'}
                </button>
              )}
            </form.Subscribe>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-base-content/70">
            {editing
              ? // AC5.6: edits never backfill and only touch future occurrences.
                'Schedule changes never backfill. Amount, category and title changes affect only future occurrences.'
              : // AC5.7: creation never backfills before its start date.
                'The rule starts posting from its start date — past due dates are not filled in.'}
          </p>
          {prefillDraft?.isRecurring && (
            <div role="note" className="alert alert-warning text-sm">
              This transaction was posted by a recurring rule — creating a rule
              here would add a second one.
            </div>
          )}
          {message && (
            <div role="alert" className="alert alert-error text-sm">
              {message}
            </div>
          )}
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <fieldset disabled={submitting} className="min-w-0 space-y-4">
                <fieldset className="space-y-1">
                  <legend className="block text-sm font-medium">Type</legend>
                  <div className="flex gap-2">
                    {KIND_OPTIONS.map((option) => (
                      <label
                        key={option}
                        className={`flex min-h-9 flex-1 cursor-pointer items-center justify-center gap-2 rounded-field border px-3 text-sm capitalize ${
                          kind === option
                            ? 'border-primary bg-primary/10 font-medium'
                            : 'border-base-300'
                        }`}
                      >
                        <input
                          type="radio"
                          name={`${id}-kind`}
                          value={option}
                          className="radio radio-xs radio-primary"
                          checked={kind === option}
                          disabled={editing}
                          onChange={() => {
                            // Category IDs belong to one kind; a kind switch
                            // must not keep a foreign selection.
                            clearField('categoryId')
                            form.setFieldValue('categoryId', '')
                            form.setFieldValue('cardId', '')
                            setKind(option)
                          }}
                        />
                        {option}
                      </label>
                    ))}
                  </div>
                  {editing && (
                    <p className="text-xs text-base-content/60">
                      The type of a rule cannot change.
                    </p>
                  )}
                </fieldset>

                <form.Field name="title" validators={{ onBlur: titleSchema }}>
                  {(field) => {
                    const error =
                      fields.title || fieldError(field.state.meta.errors)
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-title`}
                          className="block text-sm font-medium"
                        >
                          Title
                        </label>
                        <input
                          id={`${id}-title`}
                          className="input w-full"
                          placeholder="e.g. Rent"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error ? `${id}-title-error` : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            field.handleChange(event.target.value)
                          }}
                        />
                        <ErrorText id={`${id}-title-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field
                  name="amount"
                  validators={{
                    onBlur: rawTextInput(createTransactionInput.shape.amount),
                  }}
                >
                  {(field) => {
                    const error =
                      fields.amount || fieldError(field.state.meta.errors)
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
                            ref={amountRef}
                            id={`${id}-amount`}
                            className="input w-full pl-8 tabular-nums"
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="e.g. 1,250.50"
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
                        <ErrorText id={`${id}-amount-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field
                  name="categoryId"
                  validators={{ onBlur: z.uuid('Choose a category.') }}
                >
                  {(field) => {
                    const error =
                      fields.categoryId || fieldError(field.state.meta.errors)
                    // A rule's category can be archived after the fact
                    // (pausing releases the AC2.4 guard) — keep it listed
                    // so the select never shows a blank current value.
                    const archivedCurrent =
                      editing &&
                      editTarget !== null &&
                      editTarget.categoryId === field.state.value &&
                      !categoryList.some(
                        (category) => category.id === field.state.value,
                      )
                        ? editTarget
                        : undefined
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
                          disabled={categoriesPending}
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
                            {categoriesPending
                              ? 'Loading categories…'
                              : 'Choose a category…'}
                          </option>
                          {archivedCurrent && (
                            <option value={archivedCurrent.categoryId} disabled>
                              {archivedCurrent.categoryName} (archived)
                            </option>
                          )}
                          {categoryList.map((category) => (
                            <option key={category.id} value={category.id}>
                              {category.name}
                            </option>
                          ))}
                        </select>
                        {investmentReporting &&
                          kind === 'expense' &&
                          field.state.value && (
                            <p
                              role="status"
                              className="text-xs text-base-content/70"
                            >
                              {(archivedCurrent?.isInvestment ??
                              categoryList.find(
                                (category) => category.id === field.state.value,
                              )?.isInvestment) ? (
                                <>
                                  <InvestmentBadge /> Future payments count
                                  toward monthly investments.
                                </>
                              ) : (
                                'Future payments count as spending.'
                              )}
                            </p>
                          )}
                        {categoriesError && (
                          <div className="flex items-center justify-between gap-2 text-sm">
                            <p role="alert" className="text-error">
                              {categoriesError}
                            </p>
                            {onCategoriesRetry && (
                              <button
                                type="button"
                                className="btn btn-xs"
                                onClick={onCategoriesRetry}
                              >
                                Try again
                              </button>
                            )}
                          </div>
                        )}
                        <ErrorText
                          id={`${id}-category-error`}
                          message={error}
                        />
                      </div>
                    )
                  }}
                </form.Field>

                {mode !== 'closed' && kind === 'expense' && userId && (
                  <form.Field name="cardId">
                    {(field) => (
                      <RuleCardPicker
                        userId={userId}
                        id={id}
                        currency={editTarget?.currency ?? 'INR'}
                        value={field.state.value}
                        error={fields.cardId}
                        onChange={(value) => {
                          clearField('cardId')
                          field.handleChange(value)
                        }}
                      />
                    )}
                  </form.Field>
                )}

                <form.Field
                  name="frequency"
                  validators={{
                    onBlur: createRuleInput.shape.frequency,
                  }}
                >
                  {(field) => {
                    const error =
                      fields.frequency || fieldError(field.state.meta.errors)
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-frequency`}
                          className="block text-sm font-medium"
                        >
                          Frequency
                        </label>
                        <select
                          id={`${id}-frequency`}
                          className="select w-full min-w-0"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error ? `${id}-frequency-error` : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            clearField('frequency')
                            field.handleChange(
                              event.target.value as RuleFormValues['frequency'],
                            )
                          }}
                        >
                          {RECURRING_FREQUENCIES.map((frequency) => (
                            <option key={frequency} value={frequency}>
                              {FREQUENCY_LABELS[frequency]}
                            </option>
                          ))}
                        </select>
                        <ErrorText
                          id={`${id}-frequency-error`}
                          message={error}
                        />
                      </div>
                    )
                  }}
                </form.Field>

                <div className="grid gap-4 sm:grid-cols-2">
                  <form.Field
                    name="startDate"
                    validators={{
                      onBlur: createRuleInput.shape.startDate.unwrap(),
                    }}
                  >
                    {(field) => {
                      const error =
                        fields.startDate || fieldError(field.state.meta.errors)
                      return (
                        <div>
                          <DatePicker
                            id={`${id}-start`}
                            label="Start date"
                            value={field.state.value}
                            onChange={(iso) => {
                              clearField('startDate')
                              field.handleChange(iso)
                            }}
                            onBlur={field.handleBlur}
                            today={today}
                            describedBy={
                              error ? `${id}-start-error` : undefined
                            }
                          />
                          <ErrorText id={`${id}-start-error`} message={error} />
                        </div>
                      )
                    }}
                  </form.Field>

                  <form.Field
                    name="endDate"
                    validators={{ onBlur: endDateSchema }}
                  >
                    {(field) => {
                      const error =
                        fields.endDate || fieldError(field.state.meta.errors)
                      return (
                        <div>
                          <DatePicker
                            id={`${id}-end`}
                            label={
                              <>
                                End date{' '}
                                <span className="font-normal text-base-content/60">
                                  (optional)
                                </span>
                              </>
                            }
                            value={field.state.value}
                            onChange={(iso) => {
                              clearField('endDate')
                              field.handleChange(iso)
                            }}
                            onBlur={field.handleBlur}
                            today={today}
                            // The inclusive last due date can never precede
                            // the start: earlier days are disabled in the
                            // grid (the schema check stays as the backstop).
                            min={form.getFieldValue('startDate')}
                            describedBy={
                              error ? `${id}-end-error` : `${id}-end-hint`
                            }
                          />
                          {error ? (
                            <ErrorText id={`${id}-end-error`} message={error} />
                          ) : (
                            <p
                              id={`${id}-end-hint`}
                              className="field-msg-fade min-h-5 text-sm text-base-content/60"
                            >
                              Inclusive last due date.
                            </p>
                          )}
                        </div>
                      )
                    }}
                  </form.Field>
                </div>

                <form.Field
                  name="notes"
                  validators={{
                    onBlur: createRuleInput.shape.notes.unwrap().in,
                  }}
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
                          Notes
                        </label>
                        <textarea
                          id={`${id}-notes`}
                          className="textarea w-full"
                          rows={2}
                          maxLength={500}
                          placeholder="Optional — up to 500 characters"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error
                              ? `${id}-notes-error ${id}-notes-count`
                              : `${id}-notes-count`
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            clearField('notes')
                            field.handleChange(event.target.value)
                          }}
                        />
                        <p
                          id={`${id}-notes-count`}
                          className="text-right text-xs text-base-content/60 tabular-nums"
                        >
                          {field.state.value.length}/500
                        </p>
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
    )
  },
)
