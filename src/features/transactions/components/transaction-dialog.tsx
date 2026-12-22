import { useInvestmentReporting } from '../../../hooks/use-investment-reporting'
import { InvestmentBadge } from '../../../components/investment-badge'
import {
  forwardRef,
  useId,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useForm } from '@tanstack/react-form'
import { z } from 'zod'

import { DatePicker } from '../../../components/date-picker'
import { Money } from '../../../components/money'
import { Modal } from '../../../components/modal'
import { rawTextInput } from '../../../components/raw-text'
import { TooltipButton } from '../../../components/tooltip-button'
import { addDays } from '../../../lib/dates'
import { formatMoney, parseAmount } from '../../../lib/money'
import { useDateFormat } from '../../../hooks/use-date-format'
import { formatDay, monthOf } from '../../../components/format'
import { getCategoryIcon } from '../../categories/client/appearance'
import type { CategoryDto } from '../../categories/schema'
import {
  CASH_BANK,
  UNASSIGNED,
  formValuesFor,
  isCardId,
  parseTagText,
  paymentChanges,
  recentCategoryIds,
  sameTags,
  type CreateTransactionPayload,
  type TransactionFormValues,
  type UpdateTransactionChanges,
} from '../client/draft'
import { readTransactionError } from '../client/request-error'
import {
  createTransactionInput,
  type TransactionDto,
  type TransactionKind,
} from '../schema'

const KIND_OPTIONS = ['expense', 'income', 'transfer'] as const

/** Fields the server may report inline; anything else becomes a form-level alert. */
const VISIBLE_FIELDS = ['amount', 'date', 'categoryId', 'notes', 'tags']

/**
 * The dialog validates the RAW draft (the amount is still the user's string)
 * against the feature contract's own field schemas — one source of truth,
 * no duplicated messages. `rawTextInput` keeps the contract's checks while
 * the parsed value stays out of the form: the amount reaches the server as
 * the user typed it, and the server's schema is the one parse (ADR-0005).
 */
const amountField = rawTextInput(createTransactionInput.shape.amount)
const dateField = createTransactionInput.shape.date
const notesField = rawTextInput(createTransactionInput.shape.notes.unwrap())
const tagsField = createTransactionInput.shape.tags.unwrap()

/**
 * One schema per visible mode. The form-level validator picks the schema
 * that matches what is on screen, so an error can only ever point at a
 * control the user can see — a repayment has no category, and its card is
 * the required destination.
 */
const ordinaryDraftSchema = z.object({
  amount: amountField,
  date: dateField,
  categoryId: z.uuid('Choose a category.'),
  // Any selection is valid for an expense (Cash & Bank, a card or, on a
  // legacy row, Unassigned); income does not show the control at all.
  method: z.string(),
  notes: notesField,
  tags: tagsField,
})
const repaymentDraftSchema = z.object({
  amount: amountField,
  date: dateField,
  method: z.uuid('Choose the card you paid.'),
  notes: notesField,
  tags: tagsField,
})

/** The select's option shape; the page passes its active cards. */
export interface PaymentCardOption {
  id: string
  name: string
}

interface TransactionDialogProps {
  userId?: string
  /** The server-provided "today" — the create date default (AC3.1). */
  today: string
  /**
   * The user's active categories per kind (the page owns the query — this
   * component stays a pure view). Archived categories never appear.
   */
  categories: Record<'expense' | 'income', CategoryDto[]>
  /** The user's active cards, for the payment picker and repayments. */
  cards?: PaymentCardOption[]
  cardEntryEnabled?: boolean
  onMoreCards?: () => void
  cardsPending?: boolean
  cardsError?: string
  onCardsRetry?: () => void
  categoriesPending?: boolean
  categoriesError?: string
  onCategoriesRetry?: () => void
  /** Cached recent transactions, newest first — feeds the recent-categories group and the duplicate check. */
  recentTransactions?: TransactionDto[]
  /** Existing tag names for type-ahead. */
  tagSuggestions?: string[]
  /** Notifies the page so it can guard the `n` hotkey and gate its queries. */
  onOpenChange?: (open: boolean) => void
  onCreate: (value: CreateTransactionPayload) => Promise<void>
  onUpdate: (id: string, changes: UpdateTransactionChanges) => Promise<void>
}

export interface TransactionDialogHandle {
  /**
   * Opens blank-create; `kind` preselects the kind radio (URL filter — the
   * empty state's "Add your first expense/income" opens the matching kind)
   * and `cardId` preselects a repayment's destination (Settings → Pay card).
   */
  openCreate: (options?: { kind?: TransactionKind; cardId?: string }) => void
  openEdit: (transaction: TransactionDto) => void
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
  // and shift every field mid-interaction (it also makes pointer clicks land
  // on the wrong element in tests).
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

/** Colour dot + icon shown beside the category picker for the selection. */
function CategorySwatch({ category }: { category: CategoryDto }) {
  const appearance = getCategoryIcon(category.icon)
  const Icon = appearance?.Icon
  return (
    <span
      className="relative grid size-8 shrink-0 place-items-center rounded-full"
      style={{ backgroundColor: `${category.color}22` }}
    >
      {Icon && <Icon aria-hidden="true" className="size-4" />}
      <span
        aria-hidden="true"
        style={{ backgroundColor: category.color }}
        className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-base-100"
      />
      <span className="sr-only">
        {appearance?.label ?? category.icon}, color {category.color}
      </span>
    </span>
  )
}

type Mode = 'closed' | 'create' | 'edit'

/**
 * Add/edit transaction dialog (AC3.1, AC3.3, AC4.1–AC4.4, ADR-0018). The
 * page opens it imperatively (`openCreate` / `openEdit`) from the `n`
 * shortcut, the mobile floating button, the header button and the detail
 * panel. `showModal` runs SYNCHRONOUSLY inside those handlers on purpose:
 * probes (tmp tests, this branch) showed that a modal opened from an effect
 * breaks subsequent trusted radio clicks in Chromium — a synchronous call
 * inside the user gesture is the pattern the categories dialog uses. The
 * native <dialog> provides the focus trap and Escape-to-close; focus returns
 * to the opener. The amount travels as the RAW user string — only the
 * server's schema parses it into paise.
 *
 * Three kinds. Expense and income need a category; an expense also picks a
 * payment method (Cash & Bank by default, or one of the user's cards, with
 * an optional "refund" flag). "Pay card" records a repayment: the source is
 * always Cash & Bank, the destination card is required and there is no
 * category. Partial, repeated and early repayments are all allowed — the
 * only guard is a non-blocking warning for a likely duplicate.
 */
export const TransactionDialog = forwardRef<
  TransactionDialogHandle,
  TransactionDialogProps
>(function TransactionDialogBase(
  {
    today,
    userId,
    categories,
    cards = [],
    cardEntryEnabled = true,
    onMoreCards,
    cardsPending = false,
    cardsError,
    onCardsRetry,
    categoriesPending = false,
    categoriesError,
    onCategoriesRetry,
    recentTransactions,
    tagSuggestions = [],
    onOpenChange,
    onCreate,
    onUpdate,
  },
  ref,
) {
  const id = useId()
  const style = useDateFormat()
  const investmentReporting = useInvestmentReporting()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<Mode>('closed')
  const [editTarget, setEditTarget] = useState<TransactionDto | null>(null)
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const [tagDraft, setTagDraft] = useState('')
  const [kind, setKind] = useState<TransactionKind>('expense')
  // A refund is a flagged card expense: it reduces spending and card debt.
  const [refund, setRefund] = useState(false)
  const transfer = kind === 'transfer'
  const editing = mode === 'edit'
  // Only a legacy expense whose method was never recorded offers
  // "Unassigned"; new entries always get a method.
  const unassigned =
    editing &&
    editTarget?.kind === 'expense' &&
    (editTarget.paymentMethod ?? null) === null
  const categoryKey =
    userId && !transfer
      ? `expense-tracker:last-category:${userId}:${kind}`
      : undefined
  const initialDraft = useMemo(
    () => formValuesFor(editTarget ?? undefined, today),
    [editTarget, today],
  )

  /** The draft as it looked when the dialog opened — the diff base for edits. */
  const openedWith = useRef<TransactionFormValues>(initialDraft)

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
      // Validates the RAW draft minus kind (kind lives in dialog state)
      // against the schema that matches the visible fields; parsing happens
      // on the server, where the transform runs exactly once.
      onSubmit: ({ value }) => {
        const schema = transfer ? repaymentDraftSchema : ordinaryDraftSchema
        const parsed = schema.safeParse(value)
        if (parsed.success) return
        const errors: Partial<Record<keyof TransactionFormValues, string[]>> =
          {}
        for (const [name, list] of Object.entries(
          z.flattenError(parsed.error).fieldErrors,
        )) {
          if (list.length > 0) {
            errors[name as keyof TransactionFormValues] = list
          }
        }
        return errors
      },
    },
    onSubmit: async ({ value }) => {
      setMessage(undefined)
      setFields({})
      try {
        if (editing && editTarget) {
          const changes: UpdateTransactionChanges = {}
          if (value.amount !== openedWith.current.amount) {
            changes.amount = value.amount
          }
          if (value.date !== editTarget.date) changes.date = value.date
          if (transfer) {
            // A repayment's source is always Cash & Bank: only its
            // destination can change.
            if (value.method !== openedWith.current.method) {
              changes.cardId = value.method
            }
          } else {
            if (value.categoryId !== (editTarget.categoryId ?? '')) {
              changes.categoryId = value.categoryId
            }
            // Payment fields travel only when the selection really changed,
            // so an unassigned expense edited for another reason keeps its
            // unknown method (the server preserves what is omitted).
            const payment = paymentChanges({
              originalMethod: openedWith.current.method,
              method: value.method,
              refund,
              wasRefund: editTarget.isRefund === true,
            })
            if (payment) Object.assign(changes, payment)
          }
          if (value.notes.trim() !== (editTarget.notes ?? '')) {
            changes.notes = value.notes
          }
          if (!sameTags(value.tags, editTarget.tags)) changes.tags = value.tags
          // A no-op save just closes; otherwise close only after success.
          if (Object.keys(changes).length > 0) {
            await onUpdate(editTarget.id, changes)
          }
        } else {
          // Built one shape per kind so every payload matches one contract
          // variant exactly: ordinary entries send no payment fields (the
          // server defaults them), a card purchase names its card, and a
          // repayment is a transfer from Cash & Bank to the chosen card.
          const common = { amount: value.amount, date: value.date }
          const cardId = isCardId(value.method) ? value.method : ''
          const payload: CreateTransactionPayload = transfer
            ? {
                ...common,
                kind: 'transfer',
                paymentMethod: CASH_BANK,
                cardId: value.method,
              }
            : kind === 'expense' && cardId !== ''
              ? {
                  ...common,
                  kind,
                  categoryId: value.categoryId,
                  paymentMethod: 'card',
                  cardId,
                  isRefund: refund,
                }
              : { ...common, kind, categoryId: value.categoryId }
          payload.tags = value.tags
          if (value.notes.trim() !== '') payload.notes = value.notes
          await onCreate(payload)
          try {
            if (categoryKey) {
              sessionStorage.setItem(categoryKey, value.categoryId)
            }
          } catch {
            // Storage can be disabled. The transaction has already saved.
          }
        }
        dialogRef.current?.close()
      } catch (error) {
        const details = await readTransactionError(
          error,
          'Could not save the transaction. Try again.',
        )
        // The wire calls the select's field `cardId`; the dialog calls it `method`.
        const reported = Object.keys(details.fields)
        const inline: Record<string, string> = { ...details.fields }
        if (details.fields.cardId) inline.method = details.fields.cardId
        setFields(inline)
        if (
          reported.length === 0 ||
          reported.some(
            (field) => !VISIBLE_FIELDS.includes(field) && field !== 'cardId',
          )
        ) {
          setMessage(details.message)
        }
        if (details.fields.amount) {
          requestAnimationFrame(() => {
            if (dialogRef.current?.open) amountRef.current?.focus()
          })
        }
      }
    },
  })
  // Repayments have no category, so nothing loads for them.
  const categoryList = kind === 'transfer' ? [] : categories[kind]
  // Category data can arrive after quick-add opens. Keep the user's own
  // selection, and never restore an archived or foreign category.
  useEffect(() => {
    if (mode !== 'create' || !categoryKey || form.getFieldValue('categoryId'))
      return
    try {
      const saved = sessionStorage.getItem(categoryKey)
      if (saved && categoryList.some((category) => category.id === saved)) {
        form.setFieldValue('categoryId', saved, { dontUpdateMeta: true })
      }
    } catch {
      // A blank selection is fine in private browsing.
    }
  }, [categoryKey, categoryList, form, mode])

  const recentIds = useMemo(
    () => recentCategoryIds(recentTransactions ?? [], kind),
    [recentTransactions, kind],
  )
  const recentCategories = recentIds
    .map((categoryId) =>
      categoryList.find((category) => category.id === categoryId),
    )
    .filter((category): category is CategoryDto => category !== undefined)
  // One shortcut per active category. Scheduled payments already post themselves.
  const shortcuts = recentCategories
    .flatMap((category) => {
      const source = recentTransactions?.find(
        (item) =>
          item.categoryId === category.id &&
          item.kind === kind &&
          !item.isRecurring &&
          !item.deletedAt &&
          item.currency === 'INR' &&
          item.date <= today,
      )
      return source ? [{ category, source }] : []
    })
    .slice(0, 3)
  const otherCategories = categoryList.filter(
    (category) => !recentIds.includes(category.id),
  )

  /**
   * The cards the select offers. A saved row whose card has since been
   * archived keeps it as an option (named as the row remembers it), so the
   * current selection can still be shown and left unchanged.
   */
  const cardOptions = useMemo(() => {
    const savedId = editTarget?.cardId ?? null
    if (!savedId || cards.some((card) => card.id === savedId)) return cards
    return [
      ...cards,
      { id: savedId, name: editTarget?.cardName ?? 'Saved card' },
    ]
  }, [cards, editTarget])

  const clearField = (name: string) => {
    if (fields[name]) {
      setFields((previous) => {
        const next = { ...previous }
        delete next[name]
        return next
      })
    }
    if (message) setMessage(undefined)
  }

  /** Switching kind drops what cannot carry over to the new kind's fields. */
  const switchKind = (next: TransactionKind) => {
    clearField('categoryId')
    clearField('method')
    if (form.getFieldValue('categoryId')) {
      form.setFieldValue('categoryId', '', { dontUpdateMeta: true })
    }
    // A chosen card is a sensible default in every kind that uses cards;
    // Cash & Bank and "Unassigned" are not, and a repayment must pick one.
    const current = form.getFieldValue('method')
    const keepCard = isCardId(current) ? current : ''
    form.setFieldValue(
      'method',
      next === 'transfer'
        ? keepCard
        : next === 'income'
          ? CASH_BANK
          : keepCard || CASH_BANK,
      { dontUpdateMeta: true },
    )
    setRefund(false)
    setKind(next)
  }

  // MUST stay synchronous so callers can invoke it from their own event
  // handlers (see the component comment for the Chromium radio quirk).
  const openDialog = (
    target: TransactionDto | null,
    options?: { kind?: TransactionKind; cardId?: string },
  ) => {
    const values = formValuesFor(target ?? undefined, today)
    if (!target && options?.cardId) values.method = options.cardId
    openedWith.current = values
    form.reset(values)
    setKind(target?.kind ?? options?.kind ?? 'expense')
    setRefund(target?.isRefund === true)
    setTagDraft('')
    setFields({})
    setMessage(undefined)
    setMode(target ? 'edit' : 'create')
    onOpenChange?.(true)
    dialogRef.current?.showModal()
    // Amount first (AC4.2): type the amount, pick a category, Enter saves.
    requestAnimationFrame(() => amountRef.current?.focus())
  }

  useImperativeHandle(
    ref,
    () => ({
      openCreate(options) {
        setEditTarget(null)
        // Preselect the URL's kind filter so the picker starts consistent
        // with what the user is looking at; blank-create resets the category.
        openDialog(
          null,
          cardEntryEnabled || options?.kind !== 'transfer'
            ? options
            : undefined,
        )
      },
      openEdit(transaction) {
        setEditTarget(transaction)
        openDialog(transaction)
      },
    }),
    // openDialog only closes over stable setters and the `today`/`onOpenChange`
    // props listed here, so the handle can always call the latest behaviour.
    [form, today, onOpenChange, cardEntryEnabled],
  )

  const close = () => dialogRef.current?.close()

  const handleNativeClose = () => {
    // Fires for Escape, Cancel and programmatic close — one cleanup path.
    setMode('closed')
    setEditTarget(null)
    onOpenChange?.(false)
  }

  const methodHintId = `${id}-method-hint`

  return (
    <Modal
      dialogRef={dialogRef}
      title={editing ? 'Edit transaction' : 'Add transaction'}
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
                // the other fields' submit errors when they race — an
                // empty submit then silently does nothing.
                onMouseDown={(event) => event.preventDefault()}
              >
                {submitting && (
                  <span
                    className="loading loading-spinner size-4"
                    aria-hidden="true"
                  />
                )}
                {editing ? 'Save changes' : 'Add transaction'}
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
              <fieldset className="space-y-1">
                <legend className="block text-sm font-medium">Type</legend>
                <div className="flex gap-2">
                  {KIND_OPTIONS.filter(
                    (option) =>
                      option !== 'transfer' || cardEntryEnabled || transfer,
                  ).map((option) => (
                    <label
                      key={option}
                      className={`flex min-h-9 flex-1 cursor-pointer items-center justify-center gap-2 rounded-field border px-2 text-sm capitalize ${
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
                        onChange={() => switchKind(option)}
                      />
                      {option === 'transfer' ? 'Pay card' : option}
                    </label>
                  ))}
                </div>
                {editing && (
                  <p className="text-xs text-base-content/60">
                    The type of a saved transaction cannot change.
                  </p>
                )}
              </fieldset>

              {mode === 'create' && shortcuts.length > 0 && (
                <form.Subscribe selector={(state) => state.isDirty}>
                  {(dirty) => (
                    <fieldset
                      disabled={dirty || !!tagDraft}
                      className="min-w-0 space-y-1"
                    >
                      <legend className="text-xs font-medium text-base-content/75">
                        Repeat recent
                      </legend>
                      <div className="flex gap-2 overflow-x-auto py-1">
                        {shortcuts.map(({ category, source }) => (
                          <button
                            key={category.id}
                            type="button"
                            className="btn btn-sm h-auto min-h-10 shrink-0 flex-col items-start gap-0.5 bg-base-200 py-1"
                            onClick={() => {
                              const draft = formValuesFor(source, today)
                              form.setFieldValue('amount', draft.amount)
                              form.setFieldValue('categoryId', draft.categoryId)
                              form.setFieldValue('tags', [...draft.tags])
                              form.setFieldValue('notes', draft.notes)
                              // Repeating a card purchase starts on the same card.
                              if (isCardId(draft.method)) {
                                form.setFieldValue('method', draft.method)
                              }
                              setFields({})
                              setMessage(undefined)
                              requestAnimationFrame(() =>
                                amountRef.current?.select(),
                              )
                            }}
                          >
                            <span className="max-w-28 truncate text-xs">
                              {category.name}
                            </span>
                            <Money
                              value={formatMoney(
                                source.amountMinor,
                                source.currency,
                              )}
                            />
                          </button>
                        ))}
                      </div>
                    </fieldset>
                  )}
                </form.Subscribe>
              )}

              <form.Field name="amount" validators={{ onBlur: amountField }}>
                {(field) => {
                  const error =
                    fields.amount || fieldError(field.state.meta.errors)
                  let preview: string | undefined
                  try {
                    preview = formatMoney(parseAmount(field.state.value), 'INR')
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
                      {preview && !error && (
                        <p className="text-sm text-base-content/60">
                          Records as{' '}
                          <Money value={preview} className="font-medium" />
                        </p>
                      )}
                      <ErrorText id={`${id}-amount-error`} message={error} />
                    </div>
                  )
                }}
              </form.Field>

              <form.Field name="date" validators={{ onBlur: dateField }}>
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
                      <div className="mt-2 flex gap-2">
                        {(
                          [
                            ['Today', today],
                            ['Yesterday', addDays(today, -1)],
                          ] as const
                        ).map(([label, day]) => (
                          <button
                            key={day}
                            type="button"
                            className="btn btn-sm rounded-full aria-pressed:bg-primary/10 aria-pressed:text-primary"
                            aria-pressed={field.state.value === day}
                            onClick={() => {
                              clearField('date')
                              field.handleChange(day)
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <ErrorText id={`${id}-date-error`} message={error} />
                      {/* BUD-01 D11: a non-blocking heads-up for a date in
                          an earlier month than the dialog's "today" (the
                          server-provided day, like everywhere else). Derived
                          allowance means backdated edits recalculate later
                          months the moment they are read — the user should
                          know before saving, but saving stays allowed. */}
                      {monthOf(field.state.value) < monthOf(today) && (
                        <p
                          role="status"
                          className="text-sm text-warning wrap-anywhere"
                        >
                          This date is in a closed month. Past reports and any
                          carried budget allowance from that month onward are
                          recalculated.
                        </p>
                      )}
                    </div>
                  )
                }}
              </form.Field>

              {kind !== 'income' && cardEntryEnabled && (
                <form.Field name="method">
                  {(field) => {
                    const error =
                      fields.method || fieldError(field.state.meta.errors)
                    // A repayment's destination, or the card behind an
                    // expense. Cash & Bank and Unassigned are not cards.
                    const cardId = isCardId(field.state.value)
                      ? field.state.value
                      : ''
                    const card = cardOptions.find(
                      (option) => option.id === cardId,
                    )
                    const describedBy = [
                      error && `${id}-method-error`,
                      methodHintId,
                    ]
                      .filter(Boolean)
                      .join(' ')
                    return (
                      <div className="space-y-2">
                        <div className="space-y-1">
                          <label
                            htmlFor={`${id}-method`}
                            className="block text-sm font-medium"
                          >
                            {transfer ? 'Card to pay' : 'Payment method'}
                          </label>
                          <select
                            id={`${id}-method`}
                            className="select w-full min-w-0"
                            value={field.state.value}
                            aria-invalid={!!error}
                            aria-describedby={describedBy || undefined}
                            onChange={(event) => {
                              // A different method is never a refund of the
                              // previous one: the flag restarts with the card.
                              clearField('method')
                              setRefund(false)
                              field.handleChange(event.target.value)
                            }}
                          >
                            {transfer && (
                              <option value="" disabled>
                                {cardsPending
                                  ? 'Loading cards…'
                                  : 'Choose a card…'}
                              </option>
                            )}
                            {!transfer && (
                              <option value={CASH_BANK}>Cash &amp; Bank</option>
                            )}
                            {!transfer && unassigned && (
                              <option value={UNASSIGNED}>Unassigned</option>
                            )}
                            {cardOptions.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.name}
                              </option>
                            ))}
                          </select>
                          <ErrorText
                            id={`${id}-method-error`}
                            message={error}
                          />
                        </div>
                        {cardsError && (
                          <div className="flex items-center justify-between gap-2 text-sm">
                            <p role="alert" className="text-error">
                              {cardsError}
                            </p>
                            {onCardsRetry && (
                              <button
                                type="button"
                                className="btn btn-xs"
                                onClick={onCardsRetry}
                              >
                                Try again
                              </button>
                            )}
                          </div>
                        )}
                        {onMoreCards && (
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={onMoreCards}
                          >
                            Load more cards
                          </button>
                        )}
                        {/* Kept in the DOM (also for assistive tech): the
                            hints are essential on touch, where nothing is
                            explained on hover. */}
                        <p
                          id={methodHintId}
                          className="text-xs text-base-content/70"
                        >
                          {transfer
                            ? 'Pays this card from Cash & Bank. It lowers your cash and the card’s balance — it is not spending. Partial, repeated and early payments are fine.'
                            : card
                              ? refund
                                ? 'A refund reduces the card’s balance in the month you receive it.'
                                : 'A card purchase increases the card’s balance. Pay the card back later with Pay card.'
                              : field.state.value === UNASSIGNED
                                ? 'This expense has no payment method yet. Choose Cash & Bank or a card so your cash flow is complete.'
                                : cards.length === 0 &&
                                    !cardsPending &&
                                    !cardOptions.length
                                  ? 'No cards yet — add one under Settings → Payment methods.'
                                  : ''}
                        </p>
                        {transfer && card && (
                          <form.Subscribe selector={(state) => state.values}>
                            {(values) => {
                              const duplicate = likelyDuplicate(
                                recentTransactions ?? [],
                                {
                                  cardId,
                                  amount: values.amount,
                                  date: values.date,
                                  today,
                                  style,
                                  excludeId: editTarget?.id,
                                },
                              )
                              return duplicate ? (
                                <p
                                  role="status"
                                  className="text-sm text-warning wrap-anywhere"
                                >
                                  {duplicate}
                                </p>
                              ) : null
                            }}
                          </form.Subscribe>
                        )}
                        {!transfer && card && (
                          <label className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="checkbox checkbox-sm"
                              checked={refund}
                              onChange={(event) =>
                                setRefund(event.target.checked)
                              }
                            />
                            Refund to this card
                          </label>
                        )}
                      </div>
                    )
                  }}
                </form.Field>
              )}

              {!transfer && (
                <form.Field
                  name="categoryId"
                  validators={{ onBlur: z.uuid('Choose a category.') }}
                >
                  {(field) => {
                    const error =
                      fields.categoryId || fieldError(field.state.meta.errors)
                    const selected = categoryList.find(
                      (category) => category.id === field.state.value,
                    )
                    return (
                      <div className="space-y-1">
                        <label
                          htmlFor={`${id}-category`}
                          className="block text-sm font-medium"
                        >
                          Category
                        </label>
                        <div className="flex items-center gap-2">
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
                            {recentCategories.length > 0 && (
                              <optgroup label="Recently used">
                                {recentCategories.map((category) => (
                                  <option key={category.id} value={category.id}>
                                    {category.name}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            {otherCategories.length > 0 && (
                              <optgroup label="All categories">
                                {otherCategories.map((category) => (
                                  <option key={category.id} value={category.id}>
                                    {category.name}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                          {selected && <CategorySwatch category={selected} />}
                        </div>
                        {investmentReporting &&
                          kind === 'expense' &&
                          field.state.value && (
                            <p
                              role="status"
                              className="text-xs text-base-content/70"
                            >
                              {(
                                editing &&
                                editTarget?.categoryId === field.state.value
                                  ? editTarget.reportingClassification ===
                                    'investment'
                                  : selected?.isInvestment
                              ) ? (
                                <>
                                  <InvestmentBadge />{' '}
                                  {refund
                                    ? 'Reduces contributions in the refund month.'
                                    : 'Included in savings.'}
                                </>
                              ) : refund ? (
                                'Reduces spending in the refund month.'
                              ) : (
                                'Counts as spending.'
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
              )}

              <form.Field name="tags">
                {(field) => {
                  const error =
                    fields.tags || fieldError(field.state.meta.errors)
                  const suggestions = tagSuggestions.filter(
                    (tag) =>
                      !field.state.value.some(
                        (chosen) => chosen.toLowerCase() === tag.toLowerCase(),
                      ),
                  )
                  const commit = () => {
                    const tags = parseTagText(tagDraft)
                    if (tags.length === 0) return
                    clearField('tags')
                    field.setValue([...field.state.value, ...tags])
                    setTagDraft('')
                  }
                  return (
                    <div className="space-y-2">
                      <label
                        htmlFor={`${id}-tags`}
                        className="block text-sm font-medium"
                      >
                        Tags
                      </label>
                      {field.state.value.length > 0 && (
                        <ul
                          className="flex flex-wrap gap-1.5"
                          aria-label="Tags on this transaction"
                        >
                          {field.state.value.map((tag, index) => (
                            <li key={`${tag}-${index}`}>
                              <span className="badge badge-ghost badge-sm gap-0.5">
                                {tag}
                                <TooltipButton
                                  type="button"
                                  className="ml-0.5 text-base-content/60 hover:text-error"
                                  aria-label={`Remove tag ${tag}`}
                                  onClick={() =>
                                    field.setValue(
                                      field.state.value.filter(
                                        (_, at) => at !== index,
                                      ),
                                    )
                                  }
                                >
                                  ×
                                </TooltipButton>
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <input
                        id={`${id}-tags`}
                        className="input w-full"
                        list={`${id}-tag-options`}
                        autoComplete="off"
                        placeholder="Add a tag — comma or Enter adds it"
                        value={tagDraft}
                        aria-invalid={!!error}
                        aria-describedby={
                          error ? `${id}-tags-error` : undefined
                        }
                        onBlur={() => commit()}
                        onChange={(event) => {
                          const next = event.target.value
                          if (/[,\n]$/.test(next)) {
                            clearField('tags')
                            field.setValue([
                              ...field.state.value,
                              ...parseTagText(next),
                            ])
                            setTagDraft('')
                          } else {
                            setTagDraft(next)
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter') return
                          if (tagDraft.trim() === '') return
                          // Enter commits the pending tag INSTEAD of
                          // submitting the form (that is what the save
                          // button is for) — the standard tag-composer
                          // behaviour.
                          event.preventDefault()
                          commit()
                        }}
                      />
                      <datalist id={`${id}-tag-options`}>
                        {suggestions.map((tag) => (
                          <option key={tag} value={tag} />
                        ))}
                      </datalist>
                      <ErrorText id={`${id}-tags-error`} message={error} />
                    </div>
                  )
                }}
              </form.Field>

              <form.Field name="notes">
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
})

/**
 * A likely duplicate repayment (ADR-0018): the same card, the same day and
 * the same amount as a repayment already in the cached recent rows. It is a
 * warning, never a block — repeated payments are legitimate.
 */
function likelyDuplicate(
  recent: readonly TransactionDto[],
  options: {
    cardId: string
    amount: string
    date: string
    today: string
    style: ReturnType<typeof useDateFormat>
    excludeId: string | undefined
  },
): string | undefined {
  let amountMinor: number
  try {
    amountMinor = parseAmount(options.amount)
  } catch {
    return undefined
  }
  const match = recent.find(
    (item) =>
      item.id !== options.excludeId &&
      item.kind === 'transfer' &&
      (item.cardId ?? null) === options.cardId &&
      item.date === options.date &&
      item.amountMinor === amountMinor &&
      !item.deletedAt,
  )
  if (!match) return undefined
  return `A repayment of ${formatMoney(match.amountMinor, match.currency)} to this card is already recorded on ${formatDay(match.date, options.style)}. Check before saving.`
}
