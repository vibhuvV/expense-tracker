import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChartLine } from 'lucide-react'
import { useId, useState } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import { DatePicker } from '../../../components/date-picker'
import { EmptyState } from '../../../components/empty-state'
import { formatDay, formatMonthShort } from '../../../components/format'
import {
  LoadingSkeleton,
  SkeletonCard,
} from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import { PageHeader } from '../../../components/page-header'
import { useDateFormat } from '../../../hooks/use-date-format'
import { useFlash } from '../../../hooks/use-flash'
import { formatMoney } from '../../../lib/money'
import {
  invalidateNetWorth,
  netWorthAccountsQuery,
  netWorthSeriesQuery,
  netWorthSnapshotsQuery,
} from '../client/queries'
import { readNetWorthError } from '../client/request-error'
import {
  balanceEntryInput,
  type AccountWithBalance,
  type CurrencyTotals,
  type SeriesPoint,
} from '../schema'
import {
  archiveNetWorthAccount,
  createNetWorthAccount,
  saveNetWorthSnapshots,
  updateNetWorthAccount,
} from '../server/functions'
import {
  AccountDialog,
  ACCOUNT_KIND_LABELS,
  type AccountDialogPayload,
} from './account-dialog'
import { AccountHistoryDialog } from './account-history-dialog'
import { NetWorthChartCard } from './net-worth-chart'

/** Chart spans offered in the range select (the schema caps at 120). */
const RANGE_OPTIONS = [6, 12, 24, 60, 120] as const

interface NetWorthPageProps {
  userId: string
  /** Server-provided today (route loader) — the date anchor never derives. */
  today: string
  /** The chart's month span (URL default applied by the route; null = server default). */
  months?: number
  onMonthsChange?: (months: number) => void
}

/**
 * The net worth page (AC10.1–AC10.6): current balances with per-currency
 * totals, the "Update balances" form for one date, the as-of chart with
 * its text tables, and the snapshot history. All data comes from the
 * feature's server functions; balance inputs stay RAW signed strings —
 * the contract parses them exactly once, server-side (ADR-0005).
 */
export function NetWorthPage({
  userId,
  today,
  months,
  onMonthsChange,
}: NetWorthPageProps) {
  const client = useQueryClient()
  const style = useDateFormat()
  const [flashMessage, flash] = useFlash()

  const accountsQuery = useQuery(netWorthAccountsQuery(userId))
  const seriesQuery = useQuery(netWorthSeriesQuery(userId, months))
  const snapshotsQuery = useQuery(netWorthSnapshotsQuery(userId))
  const refresh = () => invalidateNetWorth(client, userId)

  const saveAccount = useMutation({
    // The dialog maps server refusals into its own fields, so errors are
    // rethrown unmapped on purpose (goal-dialog precedent).
    mutationFn: async (payload: AccountDialogPayload) => {
      if (payload.kind === 'create') {
        return createNetWorthAccount({
          data: {
            name: payload.name,
            type: payload.type,
            kind: payload.accountKind,
            ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
          },
        })
      }
      return updateNetWorthAccount({
        data: { id: payload.id, ...payload.changes },
      })
    },
    onSuccess: async (_dto, payload) => {
      await refresh()
      flash(payload.kind === 'create' ? 'Account created.' : 'Account updated.')
    },
  })

  const archive = useMutation({
    mutationFn: async (input: { id: string; name: string }) => {
      try {
        return await archiveNetWorthAccount({ data: { id: input.id } })
      } catch (error) {
        throw new Error(
          (
            await readNetWorthError(
              error,
              'Could not archive the account. Try again.',
            )
          ).message,
        )
      }
    },
    onSuccess: async (_dto, variables) => {
      await refresh()
      flash(`Archived ${variables.name}.`)
    },
  })

  const busy = saveAccount.isPending || archive.isPending
  const data = accountsQuery.data
  const active = (data?.accounts ?? []).filter(
    (account) => account.archivedAt === null,
  )
  const archived = (data?.accounts ?? []).filter(
    (account) => account.archivedAt !== null,
  )

  return (
    <>
      <PageHeader
        title="Net worth"
        description="Assets minus liabilities, over time."
        actions={
          <AccountDialog
            disabled={busy}
            onSave={(payload) => saveAccount.mutateAsync(payload)}
          />
        }
      />

      {accountsQuery.isPending && (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading net worth…</span>
          <SkeletonCard />
          <SkeletonCard />
        </div>
      )}

      {(accountsQuery.isError ||
        snapshotsQuery.isError ||
        seriesQuery.isError) && (
        <div className="alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">
            {accountsQuery.error?.message ??
              seriesQuery.error?.message ??
              snapshotsQuery.error?.message}
          </p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={
              accountsQuery.isFetching ||
              seriesQuery.isFetching ||
              snapshotsQuery.isFetching
            }
            onClick={() => {
              void accountsQuery.refetch()
              void seriesQuery.refetch()
              void snapshotsQuery.refetch()
            }}
          >
            Try again
          </button>
        </div>
      )}

      {/* ONE canonical create trigger — the header action (the budgets
          precedent), mirroring the goals fix. */}
      {data && data.accounts.length === 0 && (
        <EmptyState
          icon={ChartLine}
          title="No accounts yet"
          body="Add your first asset or liability — bank account, cash, investments, property, loan or card — then save a dated balance to start the net-worth history. Press New account above."
        />
      )}

      {data && data.accounts.length > 0 && (
        <div className="space-y-8">
          {data.totals.map((totals) => (
            <TotalsCards
              key={totals.currency}
              totals={totals}
              asOfDate={data.asOfDate}
              style={style}
              showCurrency={data.totals.length > 1}
            />
          ))}

          <AccountLists
            accounts={active}
            userId={userId}
            style={style}
            busy={busy}
            onSave={(payload) => saveAccount.mutateAsync(payload)}
            onArchive={async (account) => {
              try {
                await archive.mutateAsync({
                  id: account.id,
                  name: account.name,
                })
              } catch (error) {
                return error instanceof Error
                  ? error.message
                  : 'Could not archive the account.'
              }
            }}
          />

          {active.length > 0 && (
            <UpdateBalancesForm
              today={today}
              accounts={active}
              flash={flash}
              refresh={refresh}
            />
          )}

          {seriesQuery.data && seriesQuery.data.points.length > 0 && (
            <section aria-label="Net worth over time">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">Net worth over time</h2>
                <RangeSelect
                  months={months}
                  current={months ?? 12}
                  onChange={onMonthsChange}
                />
              </div>
              <div className="mt-3">
                <NetWorthChartCard points={seriesQuery.data.points} />
              </div>
            </section>
          )}

          {seriesQuery.data && seriesQuery.data.points.length > 0 && (
            <section aria-label="Net worth history">
              <h2 className="text-lg font-semibold">History</h2>
              <p className="mt-1 text-sm text-base-content/70">
                Totals as of each month's end — the same numbers the chart
                draws, newest first.
              </p>
              <div className="mt-3 space-y-6">
                {currenciesOfPoints(seriesQuery.data.points).map((currency) => (
                  <HistoryTable
                    key={currency}
                    currency={currency}
                    points={seriesQuery.data.points}
                  />
                ))}
              </div>
            </section>
          )}

          <section aria-label="Recent snapshots">
            <h2 className="text-lg font-semibold">Recent snapshots</h2>
            <SnapshotsTable userId={userId} style={style} />
          </section>

          {archived.length > 0 && (
            <section aria-label="Archived accounts">
              <h2 className="text-lg font-semibold">Archived</h2>
              <p className="mt-1 text-sm text-base-content/70">
                Kept out of the current totals; their balance history stays in
                the chart and tables. You can restore them from Trash.
              </p>
              <ul className="mt-3 space-y-3">
                {archived.map((account) => (
                  <li key={account.id}>
                    <article
                      aria-labelledby={`archived-${account.id}`}
                      className="rounded-box border border-base-300 bg-base-200/40 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3
                              id={`archived-${account.id}`}
                              className="font-medium wrap-anywhere"
                            >
                              {account.name}
                            </h3>
                            <span className="badge badge-sm badge-ghost">
                              Archived
                            </span>
                          </div>
                          <p className="mt-0.5 text-sm text-base-content/60">
                            {ACCOUNT_KIND_LABELS[account.kind]}
                            {account.archivedAt
                              ? ` · archived ${formatDay(account.archivedAt.slice(0, 10), style)}`
                              : ''}
                          </p>
                        </div>
                        <span className="text-sm tabular-nums">
                          {account.currentBalanceMinor === null
                            ? 'No balance yet'
                            : formatMoney(
                                account.currentBalanceMinor,
                                account.currency,
                              )}
                        </span>
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      <p role="status" className="sr-only">
        {flashMessage}
      </p>
    </>
  )
}

/* --------------------------------------------------------------------- *
 * Current totals (AC10.3/AC10.5): one stat row per currency.
 * --------------------------------------------------------------------- */

function TotalsCards({
  totals,
  asOfDate,
  style,
  showCurrency,
}: {
  totals: CurrencyTotals
  asOfDate: string
  style: ReturnType<typeof useDateFormat>
  showCurrency: boolean
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="text-lg font-semibold">
        Current net worth
        {showCurrency ? ` (${totals.currency})` : ''}
      </h2>
      <p className="mt-1 text-sm text-base-content/70">
        As of {formatDay(asOfDate, style)} — each account's latest snapshot.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="rounded-box border border-base-300 bg-base-100 p-4">
          <p className="text-xs font-medium tracking-wide text-base-content/60 uppercase">
            Assets
          </p>
          <p className="mt-1 text-xl font-semibold text-success">
            <Money value={formatMoney(totals.assetsMinor, totals.currency)} />
          </p>
        </div>
        <div className="rounded-box border border-base-300 bg-base-100 p-4">
          <p className="text-xs font-medium tracking-wide text-base-content/60 uppercase">
            Liabilities
          </p>
          <p className="mt-1 text-xl font-semibold text-error">
            <Money
              value={formatMoney(totals.liabilitiesMinor, totals.currency)}
            />
          </p>
        </div>
        <div
          data-net-negative={totals.netMinor < 0}
          className="rounded-box border border-base-300 bg-base-100 p-4"
        >
          <p className="text-xs font-medium tracking-wide text-base-content/60 uppercase">
            Net worth
          </p>
          <p
            className={`mt-1 text-xl font-semibold ${
              totals.netMinor < 0 ? 'text-error' : 'text-primary'
            }`}
          >
            <Money value={formatMoney(totals.netMinor, totals.currency)} />
          </p>
        </div>
      </div>
    </section>
  )
}

/* --------------------------------------------------------------------- *
 * Accounts (AC10.1): asset and liability cards with edit + archive.
 * --------------------------------------------------------------------- */

function AccountCard({
  account,
  userId,
  style,
  busy,
  onSave,
  onArchive,
}: {
  account: AccountWithBalance
  userId: string
  style: ReturnType<typeof useDateFormat>
  busy: boolean
  onSave: (payload: AccountDialogPayload) => Promise<unknown>
  onArchive: () => Promise<void | string>
}) {
  const nameId = useId()
  const balance = account.currentBalanceMinor
  return (
    <li>
      <article
        aria-labelledby={nameId}
        className="rounded-box border border-base-300 bg-base-100 p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={nameId} className="font-medium wrap-anywhere">
                {account.name}
              </h3>
              <span className="badge badge-sm badge-outline">
                {ACCOUNT_KIND_LABELS[account.kind]}
              </span>
            </div>
            <p className="mt-0.5 text-sm text-base-content/60">
              {account.lastSnapshotDate
                ? `Last saved ${formatDay(account.lastSnapshotDate, style)}`
                : 'No snapshot yet'}
            </p>
            {account.notes && (
              <p className="mt-1 text-sm text-base-content/60 wrap-anywhere">
                {account.notes}
              </p>
            )}
          </div>
          <div className="flex flex-col items-end gap-1">
            {balance === null ? (
              <span className="text-base-content/60">No balance yet</span>
            ) : (
              <Money
                value={formatMoney(balance, account.currency)}
                className={`text-lg font-semibold ${
                  balance < 0 ? 'text-error' : ''
                }`}
              />
            )}
            <div className="flex items-center gap-1">
              <AccountHistoryDialog userId={userId} account={account} />
              <AccountDialog
                account={account}
                disabled={busy}
                onSave={onSave}
              />
              <ConfirmDialog
                trigger={
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    aria-label={`Archive ${account.name}`}
                    disabled={busy}
                    className="btn btn-ghost btn-sm text-error"
                  >
                    Archive
                  </button>
                }
                title="Archive account"
                body={`Archive “${account.name}”? It leaves the current totals and the update-balances form — its balance history stays in the chart and tables, and you can restore it from Trash.`}
                confirmLabel="Archive account"
                destructive
                onConfirm={onArchive}
              />
            </div>
          </div>
        </div>
      </article>
    </li>
  )
}

/** The active-account lists, split by the side of net they sit on. */
function AccountLists({
  accounts,
  userId,
  style,
  busy,
  onSave,
  onArchive,
}: {
  accounts: AccountWithBalance[]
  userId: string
  style: ReturnType<typeof useDateFormat>
  busy: boolean
  onSave: (payload: AccountDialogPayload) => Promise<unknown>
  onArchive: (account: AccountWithBalance) => Promise<void | string>
}) {
  const assets = accounts.filter((account) => account.type === 'asset')
  const liabilities = accounts.filter((account) => account.type === 'liability')
  const groups = [
    { title: 'Assets', list: assets },
    { title: 'Liabilities', list: liabilities },
  ]
  return (
    <>
      {groups.map(
        (group) =>
          group.list.length > 0 && (
            <section key={group.title} aria-label={group.title}>
              <h2 className="text-lg font-semibold">{group.title}</h2>
              <ul className="mt-3 space-y-3">
                {group.list.map((account) => (
                  <AccountCard
                    key={account.id}
                    account={account}
                    userId={userId}
                    style={style}
                    busy={busy}
                    onSave={onSave}
                    onArchive={() => onArchive(account)}
                  />
                ))}
              </ul>
            </section>
          ),
      )}
    </>
  )
}

/* --------------------------------------------------------------------- *
 * Update balances (AC10.2): one date, one signed raw-string input per
 * active account, one submit → saveNetWorthSnapshots.
 * --------------------------------------------------------------------- */

/** The contract's own balance-field checks (messages, no transform). */
const balanceField = balanceEntryInput.shape.balance.in

function UpdateBalancesForm({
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

  // Prefill each input with the account's latest balance (a formatted,
  // signed RAW string — parseSignedBalance accepts the ₹ symbol), so a
  // full "as of today" save is one click. Re-seed when the server's
  // account snapshot changes (e.g. after a save or an account edit).
  const accountsKey = accounts
    .map((account) => `${account.id}:${account.currentBalanceMinor ?? 'none'}`)
    .join('|')
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      accounts.map((account) => [
        account.id,
        account.currentBalanceMinor === null
          ? ''
          : formatMoney(account.currentBalanceMinor, account.currency),
      ]),
    ),
  )
  const [seededKey, setSeededKey] = useState(accountsKey)
  if (seededKey !== accountsKey) {
    setSeededKey(accountsKey)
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
  }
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
      flash(
        `Balances saved as of ${formatDay(result.asOfDate, style)}${
          result.updated > 0 ? ' (that date was overwritten)' : ''
        }.`,
      )
    },
  })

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

  return (
    <section aria-label="Update balances">
      <h2 className="text-lg font-semibold">Update balances</h2>
      <p className="mt-1 text-sm text-base-content/70">
        Each account's balance as of one date. Saving the same date again
        overwrites it.
      </p>
      <form
        className="mt-3 rounded-box border border-base-300 bg-base-100 p-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {save.isError && (
          <div role="alert" className="alert alert-error mb-4 text-sm">
            {save.error.message}
          </div>
        )}
        {message && (
          <p role="alert" className="field-msg-fade mb-4 text-sm text-error">
            {message}
          </p>
        )}
        <div className="max-w-xs">
          <DatePicker
            id={`${id}-date`}
            label="As of date"
            value={date}
            onChange={(iso) => setDate(iso)}
            today={today}
            describedBy={`${id}-date-hint`}
          />
        </div>
        <p id={`${id}-date-hint`} className="sr-only">
          Past dates correct history; the default is today.
        </p>
        <ul className="mt-2 space-y-3">
          {accounts.map((account) => {
            const error = errors[account.id]
            return (
              <li key={account.id} className="space-y-1">
                <label
                  htmlFor={`${id}-balance-${account.id}`}
                  className="block text-sm font-medium wrap-anywhere"
                >
                  Balance — {account.name}
                </label>
                <input
                  id={`${id}-balance-${account.id}`}
                  className="input w-full max-w-xs tabular-nums"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="e.g. 25,000 or -1,250.50"
                  value={values[account.id] ?? ''}
                  aria-invalid={!!error}
                  aria-describedby={
                    error ? `${id}-balance-${account.id}-error` : undefined
                  }
                  onChange={(event) => {
                    if (error || message) {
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
                    Enter what you owe as a positive number; use a minus only
                    for a negative balance.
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
        <button
          type="submit"
          className="btn btn-primary mt-4"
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
      </form>
    </section>
  )
}

/* --------------------------------------------------------------------- *
 * Chart range + history tables (AC10.4, the chart's visible text table).
 * --------------------------------------------------------------------- */

function RangeSelect({
  months,
  current,
  onChange,
}: {
  months: number | undefined
  current: number
  onChange?: (months: number) => void
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-xs font-medium text-base-content/70">
        Range
      </label>
      <select
        id={id}
        className="select select-sm"
        value={current}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (next === (months ?? 12)) return
          onChange?.(next)
        }}
      >
        {RANGE_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {option >= 12
              ? `${option / 12} year${option === 12 ? '' : 's'}`
              : `${option} months`}
          </option>
        ))}
      </select>
    </div>
  )
}

/** The currencies a series covers, in first-seen order (INR is first in
 * practice; extra currencies render as additional tables, never merged). */
function currenciesOfPoints(points: SeriesPoint[]): string[] {
  const currencies: string[] = []
  for (const point of points) {
    for (const total of point.totals) {
      if (!currencies.includes(total.currency)) currencies.push(total.currency)
    }
  }
  return currencies
}

function HistoryTable({
  currency,
  points,
}: {
  currency: string
  points: SeriesPoint[]
}) {
  // Newest first reads like a statement; the chart keeps ascending order.
  const rows = [...points].reverse()
  return (
    <div className="overflow-x-auto">
      <table className="table table-sm">
        <caption className="sr-only">
          Net worth history in {currency} — totals as of each month's end,
          newest first.
        </caption>
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col">Assets</th>
            <th scope="col">Liabilities</th>
            <th scope="col">Net</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((point) => {
            const totals = point.totals.find(
              (total) => total.currency === currency,
            )
            return (
              <tr key={point.month}>
                <th scope="row">{formatMonthShort(point.month)}</th>
                <td className="tabular-nums">
                  {totals ? (
                    <Money value={formatMoney(totals.assetsMinor, currency)} />
                  ) : (
                    '—'
                  )}
                </td>
                <td className="tabular-nums">
                  {totals ? (
                    <Money
                      value={formatMoney(totals.liabilitiesMinor, currency)}
                    />
                  ) : (
                    '—'
                  )}
                </td>
                <td className="tabular-nums">
                  {totals ? (
                    <Money
                      value={formatMoney(totals.netMinor, currency)}
                      className={totals.netMinor < 0 ? 'text-error' : ''}
                    />
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function SnapshotsTable({
  userId,
  style,
}: {
  userId: string
  style: ReturnType<typeof useDateFormat>
}) {
  const query = useQuery(netWorthSnapshotsQuery(userId))
  if (query.isPending) {
    return <LoadingSkeleton className="mt-3 h-16 rounded-box" />
  }
  const snapshots = query.data ?? []
  if (snapshots.length === 0) {
    return (
      <p className="mt-3 text-sm text-base-content/60">
        No snapshots saved yet — save a balance above.
      </p>
    )
  }
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="table table-sm">
        <caption className="sr-only">
          Recent balance snapshots, newest first.
        </caption>
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col">Date</th>
            <th scope="col">Balance</th>
          </tr>
        </thead>
        <tbody>
          {snapshots.map((snapshot) => (
            <tr key={`${snapshot.accountId}-${snapshot.asOfDate}`}>
              <th scope="row" className="wrap-anywhere">
                {snapshot.accountName}
              </th>
              <td className="tabular-nums">
                {formatDay(snapshot.asOfDate, style)}
              </td>
              <td
                className={`tabular-nums ${
                  snapshot.balanceMinor < 0 ? 'text-error' : ''
                }`}
              >
                <Money
                  value={formatMoney(snapshot.balanceMinor, snapshot.currency)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
