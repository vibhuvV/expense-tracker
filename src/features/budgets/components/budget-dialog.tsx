import { useForm } from '@tanstack/react-form'
import { Plus } from 'lucide-react'
import { useId, useRef, useState, type Ref } from 'react'
import { z } from 'zod'

import { Modal } from '../../../components/modal'
import { formatMonthHeading } from '../../../components/format'
import { AmountParseError, formatMoney, parseAmount } from '../../../lib/money'
import { budgetPeriodKindSchema, type BudgetPeriodKind } from '../contracts'
import {
  budgetMonthOptions,
  budgetPreviewLine,
  defaultPeriodMonth,
  openingCarryVisible,
} from '../client/period-form'
import { readBudgetError } from '../client/request-error'
import { setBudgetInput, type BudgetProgress } from '../schema'

/**
 * The dialog validates the RAW draft (the amounts are still the user's
 * strings) against the feature contract's own field schemas — one source
 * of truth, no duplicated messages. The `.in` half of each amount pipe
 * keeps the contract's checks and messages but drops the TRANSFORM (the
 * same reasoning as the transaction dialog): the raw strings must reach
 * the server, where the schema parses them into paise exactly once.
 * An empty cap string means "leave the cap as it is" — the server inherits
 * omitted fields — so it bypasses the contract's amount checks.
 */
/**
 * The cap field holds a string (empty = leave the cap as it is), while the
 * contract's carryCap input also admits null to CLEAR — a type the form
 * never has. Delegating to the contract schema via safeParse keeps every
 * rejection message single-sourced; the empty string bypasses it.
 */
const carryCapDraft = z.string().superRefine((value, ctx) => {
  if (value === '') return
  const parsed = setBudgetInput.shape.carryCap.unwrap().in.safeParse(value)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      ctx.addIssue({ code: 'custom', message: issue.message })
    }
  }
})

const draftSchema = z.strictObject({
  categoryId: setBudgetInput.shape.categoryId,
  amount: setBudgetInput.shape.amount.in,
  month: setBudgetInput.shape.month.unwrap(),
  periodKind: budgetPeriodKindSchema,
  openingCarry: setBudgetInput.shape.openingCarry.unwrap().in,
  carryCap: carryCapDraft,
})

/**
 * The period radio's copy (AC8.7–AC8.9, plan §Readers): one line of help
 * each, always visible — touch users get no hover explanations.
 */
const PERIOD_OPTIONS: ReadonlyArray<{
  kind: BudgetPeriodKind
  label: string
  help: string
}> = [
  {
    kind: 'monthly',
    label: 'Monthly',
    help: 'Resets every month — what today’s budgets do.',
  },
  {
    kind: 'rollover',
    label: 'Carry forward',
    help: 'Unused allowance carries into the next month.',
  },
  {
    kind: 'annual',
    label: 'Annual',
    help: 'One limit for the calendar year, measured year to date.',
  },
]

/** One pickable category for create mode (an active expense category). */
export interface BudgetCategoryOption {
  id: string
  name: string
}

interface BudgetDialogProps {
  /** The month the page is viewing — the dialog's starting month. */
  month: string
  /** The current month ("today") — the earliest month the server accepts. */
  currentMonth: string
  /** Active expense categories — create mode only (edit fixes the row). */
  categories?: BudgetCategoryOption[]
  /** Present → edit that budget's amount; absent → create a new one. */
  budget?: BudgetProgress
  disabled?: boolean
  /**
   * Receives the validated draft: the amounts stay the RAW user strings —
   * the page's mutation hands them to setBudget, whose schema parses them.
   * `openingCarry` travels only when its field was shown AND typed into
   * (an untouched field inherits the row's stored carry); `carryCap` travels
   * only when typed into — as the typed string, or as an explicit null when
   * the prefilled cap was emptied (null CLEARS the stored cap).
   */
  onSave: (value: {
    categoryId: string
    amount: string
    month: string
    periodKind: BudgetPeriodKind
    openingCarry?: string
    carryCap?: string | null
  }) => Promise<unknown>
}

/** Server field errors this dialog can place next to their field. */
const INLINE_FIELDS = [
  'amount',
  'categoryId',
  'month',
  'periodKind',
  'openingCarry',
  'carryCap',
]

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

function AmountInput({
  id,
  label,
  inputRef,
  value,
  error,
  errorId,
  placeholder,
  onBlur,
  onChange,
}: {
  id: string
  label: string
  inputRef?: Ref<HTMLInputElement>
  value: string
  error?: string
  errorId: string
  placeholder: string
  onBlur: () => void
  onChange: (value: string) => void
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-sm text-base-content/60"
        >
          ₹
        </span>
        <input
          ref={inputRef}
          id={id}
          className="input w-full pl-8 tabular-nums"
          inputMode="decimal"
          autoComplete="off"
          placeholder={placeholder}
          value={value}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          onBlur={onBlur}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
      <ErrorText id={errorId} message={error} />
    </div>
  )
}

/**
 * Set/edit budget dialog (AC8.1/AC8.3, BUD-01 AC8.7/AC8.8). Trigger-based
 * like the category dialog: the trigger opens the native <dialog>
 * synchronously inside the click (the pattern the transaction dialog
 * documents for Chromium radio clicks). The period radios follow D5/D6:
 * switching the period moves the "Applies from" month to the next month
 * (annual: the next January), an amount edit keeps the chosen month, and
 * an explicit pick always wins. The preview is composed client-side from
 * the typed figures assuming no further spend — the server's fold stays
 * the source of truth for real months.
 */
export function BudgetDialog({
  month,
  currentMonth,
  categories = [],
  budget,
  disabled,
  onSave,
}: BudgetDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const amountInput = useRef<HTMLInputElement>(null)
  const openingCarryInput = useRef<HTMLInputElement>(null)
  const carryCapInput = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  // The opening carry and the cap travel only when the user typed into
  // their field: an untouched field inherits the row's stored setting, so
  // merely opening and saving the dialog never rewrites history. Both are
  // prefilled from the wire (openingCarryMinor / carryCapMinor) so the user
  // SEES the stored values; emptying a prefilled cap sends an explicit null,
  // which the server reads as "clear the cap".
  const [carryTouched, setCarryTouched] = useState(false)
  const [capTouched, setCapTouched] = useState(false)
  const editing = budget !== undefined
  const title = editing ? 'Edit budget' : 'Set budget'
  // The horizon must reach every default a period switch can select (the
  // furthest is annual's next January) — a controlled select whose value
  // has no option would silently render with no match.
  const monthOptions = budgetMonthOptions(
    currentMonth,
    defaultPeriodMonth('annual', month),
  )
  const clearField = (name: string) => {
    if (fields[name]) setFields((previous) => ({ ...previous, [name]: '' }))
    if (message) setMessage(undefined)
  }

  const form = useForm({
    defaultValues: {
      categoryId: budget?.categoryId ?? '',
      amount: budget ? formatMoney(budget.baseMinor, budget.currency) : '',
      month,
      periodKind: budget?.periodKind ?? 'monthly',
      openingCarry:
        budget && budget.openingCarryMinor > 0
          ? formatMoney(budget.openingCarryMinor, budget.currency)
          : '0',
      carryCap:
        budget?.carryCapMinor != null
          ? formatMoney(budget.carryCapMinor, budget.currency)
          : '',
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
      const showCarry =
        value.periodKind === 'rollover' &&
        openingCarryVisible({
          editing,
          budgetPeriodKind: budget?.periodKind,
          viewedMonth: month,
          chosenMonth: value.month,
        })
      const payload: Parameters<typeof onSave>[0] = {
        categoryId: value.categoryId,
        amount: value.amount,
        month: value.month,
        periodKind: value.periodKind,
      }
      if (showCarry && carryTouched) payload.openingCarry = value.openingCarry
      if (value.periodKind === 'rollover' && capTouched) {
        payload.carryCap = value.carryCap.trim() === '' ? null : value.carryCap
      }
      try {
        await onSave(payload)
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
          reported.some((field) => !INLINE_FIELDS.includes(field))
        ) {
          setMessage(details.message)
        }
        const focusTarget = details.fields.amount
          ? amountInput
          : details.fields.openingCarry
            ? openingCarryInput
            : details.fields.carryCap
              ? carryCapInput
              : undefined
        if (focusTarget) {
          requestAnimationFrame(() => {
            if (dialog.current?.open) focusTarget.current?.focus()
          })
        }
      }
    },
  })

  /**
   * D5/D6: a period switch moves the effective month to its default (the
   * next month; annual the next January) and resets the carry fields, so
   * a value typed for a rollover month never leaks into another period.
   * The month stays user-editable afterwards; an amount edit never moves
   * it (AC8.3).
   */
  const switchPeriod = (next: BudgetPeriodKind) => {
    clearField('periodKind')
    clearField('openingCarry')
    clearField('carryCap')
    form.setFieldValue('month', defaultPeriodMonth(next, month), {
      dontUpdateMeta: true,
    })
    form.setFieldValue('openingCarry', '0', { dontUpdateMeta: true })
    form.setFieldValue('carryCap', '', { dontUpdateMeta: true })
    setCarryTouched(false)
    setCapTouched(false)
    form.setFieldValue('periodKind', next, { dontUpdateMeta: true })
  }

  /**
   * The draft a fresh open starts from — built from the CURRENT props, not
   * the mount-time form defaults: the page can navigate months without
   * remounting this component, and the dialog must always open on the
   * month being viewed.
   */
  const draftFor = () => ({
    categoryId: budget?.categoryId ?? '',
    amount: budget ? formatMoney(budget.baseMinor, budget.currency) : '',
    month,
    periodKind: budget?.periodKind ?? 'monthly',
    openingCarry:
      budget && budget.openingCarryMinor > 0
        ? formatMoney(budget.openingCarryMinor, budget.currency)
        : '0',
    carryCap:
      budget?.carryCapMinor != null
        ? formatMoney(budget.carryCapMinor, budget.currency)
        : '',
  })

  const open = () => {
    if (disabled || form.state.isSubmitting) return
    form.reset(draftFor())
    setMessage(undefined)
    setFields({})
    setCarryTouched(false)
    setCapTouched(false)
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
            aria-label={
              budget ? `Edit ${budget.categoryName} budget` : undefined
            }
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
            {editing ? (
              <>
                Applies to <strong>{budget.categoryName}</strong>.
              </>
            ) : (
              <>One value per expense category.</>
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
                <form.Subscribe selector={(state) => state.values.periodKind}>
                  {(periodKind) => (
                    <fieldset className="space-y-1">
                      <legend className="block text-sm font-medium">
                        Period
                      </legend>
                      <div className="space-y-1">
                        {PERIOD_OPTIONS.map((option) => (
                          <label
                            key={option.kind}
                            className={`flex cursor-pointer items-start gap-2 rounded-field border px-3 py-2 text-sm ${
                              periodKind === option.kind
                                ? 'border-primary bg-primary/5'
                                : 'border-base-300'
                            }`}
                          >
                            <input
                              type="radio"
                              name={`${id}-period`}
                              value={option.kind}
                              className="radio radio-primary radio-sm mt-0.5"
                              checked={periodKind === option.kind}
                              onChange={() => switchPeriod(option.kind)}
                            />
                            <span>
                              <span className="font-medium">
                                {option.label}
                              </span>
                              <span className="block text-xs text-base-content/70">
                                {option.help}
                              </span>
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                </form.Subscribe>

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

                <form.Field name="month">
                  {(field) => {
                    const error = fields.month
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-month`}
                          className="block text-sm font-medium"
                        >
                          Applies from
                        </label>
                        <select
                          id={`${id}-month`}
                          className="select w-full min-w-0"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error ? `${id}-month-error` : undefined
                          }
                          onChange={(event) => {
                            clearField('month')
                            field.handleChange(event.target.value)
                          }}
                        >
                          {monthOptions.map((option) => (
                            <option key={option} value={option}>
                              {formatMonthHeading(option)}
                            </option>
                          ))}
                        </select>
                        <p className="text-xs text-base-content/70">
                          Changes apply from this month; earlier months keep
                          what they had.
                        </p>
                        <ErrorText id={`${id}-month-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Subscribe selector={(state) => state.values.periodKind}>
                  {(periodKind) => (
                    <form.Field
                      name="amount"
                      validators={{
                        onBlur: setBudgetInput.shape.amount.in,
                      }}
                    >
                      {(field) => {
                        const error =
                          fields.amount || fieldError(field.state.meta.errors)
                        return (
                          /* The label follows the period (plan §Readers):
                             monthly limit, rollover monthly amount, annual
                             limit. */
                          <AmountInput
                            id={`${id}-amount`}
                            label={
                              periodKind === 'monthly'
                                ? 'Monthly limit'
                                : periodKind === 'rollover'
                                  ? 'Monthly amount'
                                  : 'Annual limit'
                            }
                            inputRef={amountInput}
                            value={field.state.value}
                            error={error}
                            errorId={`${id}-amount-error`}
                            placeholder="e.g. 5,000"
                            onBlur={field.handleBlur}
                            onChange={(next) => {
                              clearField('amount')
                              field.handleChange(next)
                            }}
                          />
                        )
                      }}
                    </form.Field>
                  )}
                </form.Subscribe>

                <form.Subscribe selector={(state) => state.values}>
                  {(values) => {
                    // Rollover only, and only when the chosen month starts a
                    // run (plan §Readers): the helper proves mid-run where it
                    // can, otherwise the field shows and the server decides.
                    const showCarry =
                      values.periodKind === 'rollover' &&
                      openingCarryVisible({
                        editing,
                        budgetPeriodKind: budget?.periodKind,
                        viewedMonth: month,
                        chosenMonth: values.month,
                      })
                    let preview: string | undefined
                    // The untouched carry field holds '0': parse it
                    // zero-tolerantly (parseAmount alone rejects zero with
                    // AmountParseError('zero'), which would swallow the whole
                    // preview in the catch below — the common case is a new
                    // rollover budget with no carry typed yet).
                    const carryMinor = () => {
                      try {
                        return parseAmount(values.openingCarry)
                      } catch (error) {
                        if (
                          error instanceof AmountParseError &&
                          error.reason === 'zero'
                        ) {
                          return 0
                        }
                        throw error
                      }
                    }
                    try {
                      preview = budgetPreviewLine({
                        periodKind: values.periodKind,
                        amountMinor: parseAmount(values.amount),
                        openingCarryMinor:
                          values.periodKind === 'rollover' ? carryMinor() : 0,
                        month: values.month,
                        currency: budget?.currency ?? 'INR',
                        yearToDate:
                          editing && budget.periodKind === 'annual'
                            ? {
                                spentMinor: budget.spentMinor,
                                year: month.slice(0, 4),
                              }
                            : undefined,
                      })
                    } catch {
                      // Instant-feedback preview only; the schema reports why.
                    }
                    return (
                      <>
                        {showCarry && (
                          <form.Field
                            name="openingCarry"
                            validators={{
                              onBlur:
                                setBudgetInput.shape.openingCarry.unwrap().in,
                            }}
                          >
                            {(field) => {
                              const error =
                                fields.openingCarry ||
                                fieldError(field.state.meta.errors)
                              return (
                                <div className="space-y-1">
                                  <AmountInput
                                    id={`${id}-opening-carry`}
                                    label="Opening carry-in"
                                    inputRef={openingCarryInput}
                                    value={field.state.value}
                                    error={error}
                                    errorId={`${id}-opening-carry-error`}
                                    placeholder="0"
                                    onBlur={field.handleBlur}
                                    onChange={(next) => {
                                      clearField('openingCarry')
                                      setCarryTouched(true)
                                      field.handleChange(next)
                                    }}
                                  />
                                  <p className="text-xs text-base-content/70">
                                    Unused allowance this budget starts with —
                                    only for the first month of a carry-forward
                                    run.
                                  </p>
                                </div>
                              )
                            }}
                          </form.Field>
                        )}
                        {values.periodKind === 'rollover' && (
                          <form.Field
                            name="carryCap"
                            validators={{ onBlur: carryCapDraft }}
                          >
                            {(field) => {
                              const error =
                                fields.carryCap ||
                                fieldError(field.state.meta.errors)
                              return (
                                <div className="space-y-1">
                                  <AmountInput
                                    id={`${id}-carry-cap`}
                                    label="Cap on carried allowance (optional)"
                                    inputRef={carryCapInput}
                                    value={field.state.value}
                                    error={error}
                                    errorId={`${id}-carry-cap-error`}
                                    placeholder="e.g. 10,000"
                                    onBlur={field.handleBlur}
                                    onChange={(next) => {
                                      clearField('carryCap')
                                      setCapTouched(true)
                                      field.handleChange(next)
                                    }}
                                  />
                                  <p className="text-xs text-base-content/70">
                                    The most allowance one month may carry
                                    forward. Empty it to remove the cap.
                                  </p>
                                </div>
                              )
                            }}
                          </form.Field>
                        )}
                        {preview && (
                          <p className="text-sm text-base-content/60">
                            {preview}
                          </p>
                        )}
                      </>
                    )
                  }}
                </form.Subscribe>
              </fieldset>
            )}
          </form.Subscribe>
        </div>
      </Modal>
    </>
  )
}
