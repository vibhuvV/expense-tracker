import { useMutation } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { useId, useRef, useState } from 'react'

import { DatePicker } from '../../../components/date-picker'
import { formatDay } from '../../../components/format'
import { Modal } from '../../../components/modal'
import { rawTextInput } from '../../../components/raw-text'
import { useDateFormat } from '../../../hooks/use-date-format'
import { formatMoney } from '../../../lib/money'
import { readNetWorthError } from '../client/request-error'
import { balanceEntryInput, type AccountWithBalance } from '../schema'
import { saveNetWorthSnapshots } from '../server/functions'

/** The contract's own balance-field checks (messages, no transform). */
const balanceField = rawTextInput(balanceEntryInput.shape.balance)

export function UpdateBalancesDialog({
  today,
  accounts,
  flash,
  refresh,
}: {
  today: string
  accounts: AccountWithBalance[]
  flash: (message: string) => void
  refresh: () => Promise<unknown>
}) {
  const id = useId()
  const style = useDateFormat()

  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [date, setDate] = useState(today)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<string>()

  const save = useMutation({
    // RAW signed strings travel untouched: saveSnapshotsInput parses them
    // into paise exactly once, server-side (ADR-0005).
    mutationFn: async (input: {
      asOfDate: string
      balances: { accountId: string; balance: string }[]
    }) => {
      try {
        return await saveNetWorthSnapshots({ data: input })
      } catch (error) {
        throw new Error(
          (
            await readNetWorthError(
              error,
              'Could not save the balances. Try again.',
            )
          ).message,
        )
      }
    },
    onSuccess: async (result) => {
      setErrors({})
      setMessage(undefined)
      await refresh()
      dialog.current?.close()
      flash(
        `Balances saved as of ${formatDay(result.asOfDate, style)}${
          result.updated > 0 ? ' (that date was overwritten)' : ''
        }.`,
      )
    },
  })

  const open = () => {
    if (save.isPending) return
    // Start each edit from the latest signed balances. A blank skips that account.
    setValues(
      Object.fromEntries(
        accounts.map((account) => [
          account.id,
          account.currentBalanceMinor === null
            ? ''
            : formatMoney(account.currentBalanceMinor, account.currency),
        ]),
      ),
    )
    setDate(today)
    setErrors({})
    setMessage(undefined)
    save.reset()
    dialog.current?.showModal()
  }

  const submit = () => {
    setMessage(undefined)
    const nextErrors: Record<string, string> = {}
    const balances: { accountId: string; balance: string }[] = []
    for (const account of accounts) {
      const raw = (values[account.id] ?? '').trim()
      // An untouched (empty) account is simply not part of this save —
      // the upsert is per account. Anything typed must parse.
      if (raw === '') continue
      const parsed = balanceField.safeParse(raw)
      if (!parsed.success) {
        nextErrors[account.id] =
          parsed.error.issues[0]?.message ?? 'Enter a valid balance.'
        continue
      }
      balances.push({ accountId: account.id, balance: raw })
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      requestAnimationFrame(() => {
        dialog.current
          ?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')
          ?.focus()
      })
      return
    }
    if (balances.length === 0) {
      setErrors({})
      setMessage('Enter at least one balance.')
      return
    }
    setErrors({})
    save.mutate({ asOfDate: date, balances })
  }

  const alert = save.isError ? save.error.message : message
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="btn btn-primary max-sm:px-2"
        aria-haspopup="dialog"
        aria-disabled={save.isPending}
        onClick={open}
      >
        <Wallet aria-hidden="true" className="size-4 max-[360px]:hidden" />{' '}
        Update balances
      </button>
      <Modal
        dialogRef={dialog}
        title="Update balances"
        onClose={() => trigger.current?.focus()}
        closeOnBackdrop={false}
        form={{
          id: `${id}-form`,
          noValidate: true,
          onSubmit: (event) => {
            event.preventDefault()
            submit()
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
            <button
              type="submit"
              className="btn btn-primary"
              disabled={save.isPending}
            >
              {save.isPending && (
                <span
                  className="loading loading-spinner size-4"
                  aria-hidden="true"
                />
              )}
              Save balances
            </button>
          </>
        }
      >
        <fieldset className="min-w-0" disabled={save.isPending}>
          {alert && (
            <div
              role="alert"
              ref={(element) => element?.scrollIntoView({ block: 'nearest' })}
              className="alert alert-error mb-4 text-sm"
            >
              {alert}
            </div>
          )}
          <DatePicker
            id={`${id}-date`}
            label="As of date"
            value={date}
            onChange={(iso) => {
              setDate(iso)
              if (save.isError) save.reset()
            }}
            today={today}
            describedBy={`${id}-date-hint`}
          />
          <p
            id={`${id}-date-hint`}
            className="mt-2 text-sm text-base-content/70"
          >
            Saving replaces balances for this date. Leave a field blank to skip
            that account.
          </p>
          <ul className="mt-4 space-y-4">
            {accounts.map((account) => {
              const error = errors[account.id]
              return (
                <li key={account.id} className="space-y-1">
                  <label
                    htmlFor={`${id}-balance-${account.id}`}
                    className="block text-sm font-medium wrap-anywhere"
                  >
                    <span className="sr-only">Balance — </span>
                    {account.name}
                  </label>
                  <input
                    id={`${id}-balance-${account.id}`}
                    className="input w-full tabular-nums"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="e.g. 25,000 or -1,250.50"
                    value={values[account.id] ?? ''}
                    aria-invalid={!!error}
                    aria-describedby={
                      error ? `${id}-balance-${account.id}-error` : undefined
                    }
                    onChange={(event) => {
                      if (message) setMessage(undefined)
                      if (save.isError) save.reset()
                      if (error) {
                        setErrors((previous) => {
                          if (!previous[account.id]) return previous
                          const { [account.id]: _cleared, ...rest } = previous
                          return rest
                        })
                      }
                      setValues((previous) => ({
                        ...previous,
                        [account.id]: event.target.value,
                      }))
                    }}
                  />
                  <p className="text-xs text-base-content/60">
                    {account.lastSnapshotDate
                      ? `Last saved ${formatDay(account.lastSnapshotDate, style)}`
                      : 'No snapshot yet'}
                    {' · '}
                    {account.currency}
                  </p>
                  {account.type === 'liability' && (
                    <p className="text-xs text-base-content/60">
                      Enter debt as a negative amount and credit as a positive
                      amount.
                    </p>
                  )}
                  {error && (
                    <p
                      id={`${id}-balance-${account.id}-error`}
                      role="alert"
                      className="field-msg-fade text-sm text-error"
                    >
                      {error}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </fieldset>
      </Modal>
    </>
  )
}
