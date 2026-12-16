import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Archive,
  Banknote,
  ChartLine,
  ChevronDown,
  CreditCard,
  HandCoins,
  House,
  Landmark,
  TrendingUp,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { useId } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import { TooltipButton } from '../../../components/tooltip-button'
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
import type {
  AccountKind,
  AccountWithBalance,
  CurrencyTotals,
  SeriesPoint,
  SnapshotDto,
} from '../schema'
import {
  archiveNetWorthAccount,
  createNetWorthAccount,
  updateNetWorthAccount,
} from '../server/functions'
import {
  AccountDialog,
  ACCOUNT_KIND_LABELS,
  type AccountDialogPayload,
} from './account-dialog'
import { AccountHistoryDialog } from './account-history-dialog'
import { NetWorthChartCard, currenciesOf } from './net-worth-chart'
import { UpdateBalancesDialog } from './update-balances-dialog'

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

  const points = seriesQuery.data?.points ?? []
  const currencies = currenciesOf(points)
  const paired =
    data?.totals.length === 1 &&
    currencies.length === 1 &&
    data.totals[0]?.currency === currencies[0]

  return (
    <>
      <PageHeader
        title="Net worth"
        description="Track what you own and what you owe."
        actions={
          <>
            <AccountDialog
              disabled={busy}
              secondary={active.length > 0}
              onSave={(payload) => saveAccount.mutateAsync(payload)}
            />
            {active.length > 0 && (
              <UpdateBalancesDialog
                today={today}
                accounts={active}
                flash={flash}
                refresh={refresh}
              />
            )}
          </>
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
          body="Press New account above to add an asset or liability. Then save your first balance to start tracking net worth."
        />
      )}

      {data && data.accounts.length > 0 && (
        <div className="@container space-y-5">
          <div
            className={`grid gap-5 ${paired ? '@3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : ''}`}
          >
            {data.totals.map((totals) => (
              <NetWorthSummary
                key={totals.currency}
                totals={totals}
                asOfDate={data.asOfDate}
                style={style}
                showCurrency={data.totals.length > 1}
              />
            ))}

            {seriesQuery.isPending && <SkeletonCard />}
            {points.length > 0 && (
              <section
                aria-label="Net worth over time"
                className="surface min-w-0 p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold sm:text-lg">
                    Net worth over time
                  </h2>
                  <RangeSelect
                    current={months ?? 12}
                    onChange={onMonthsChange}
                  />
                </div>
                <NetWorthChartCard points={points} />
              </section>
            )}
          </div>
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

          {points.length > 0 && (
            <details className="surface group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-4 font-semibold sm:p-5 [&::-webkit-details-marker]:hidden">
                Monthly history
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 group-open:rotate-180"
                />
              </summary>
              <div className="space-y-4 px-4 pb-4 sm:px-5">
                <p className="text-sm text-base-content/70">
                  Month-end totals for the selected range, including archived
                  accounts. The current month runs through today.
                </p>
                {currencies.map((currency) => (
                  <HistoryTable
                    key={currency}
                    currency={currency}
                    points={points}
                  />
                ))}
              </div>
            </details>
          )}

          <details className="surface group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-4 font-semibold sm:p-5 [&::-webkit-details-marker]:hidden">
              Recent snapshots
              <ChevronDown
                aria-hidden="true"
                className="size-4 group-open:rotate-180"
              />
            </summary>
            <div className="px-4 pb-4 sm:px-5">
              {snapshotsQuery.isPending ? (
                <LoadingSkeleton className="h-16 rounded-box" />
              ) : (
                snapshotsQuery.data && (
                  <SnapshotsTable
                    snapshots={snapshotsQuery.data}
                    style={style}
                  />
                )
              )}
            </div>
          </details>

          {archived.length > 0 && (
            <section aria-label="Archived accounts">
              <h2 className="text-lg font-semibold">Archived</h2>
              <p className="mt-1 text-sm text-base-content/70">
                These accounts are excluded from current totals. Their history
                stays in the chart. Restore them from Trash.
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
                        <span className="text-sm tabular-nums wrap-anywhere">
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

      <p
        role="status"
        className="alert alert-success fixed bottom-24 left-1/2 z-40 w-fit max-w-[calc(100dvw-2rem)] -translate-x-1/2 px-4 py-2 text-sm shadow-lg empty:hidden md:bottom-10"
      >
        {flashMessage}
      </p>
    </>
  )
}

/* --------------------------------------------------------------------- *
 * Current totals (AC10.3/AC10.5): one stat row per currency.
 * --------------------------------------------------------------------- */

function NetWorthSummary({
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
    <section
      aria-labelledby={headingId}
      className="savings-panel @container/summary flex min-w-0 flex-col justify-between gap-6 p-5 sm:p-6"
    >
      <div>
        <h2 id={headingId} className="text-sm font-medium">
          Current net worth{showCurrency ? ` (${totals.currency})` : ''}
        </h2>
        <p
          data-net-negative={totals.netMinor < 0}
          className={`mt-2 text-3xl font-semibold tracking-tight wrap-anywhere @xs/summary:text-4xl ${totals.netMinor < 0 ? 'text-error' : ''}`}
        >
          <Money value={formatMoney(totals.netMinor, totals.currency)} />
        </p>
        <p className="mt-2 text-xs opacity-80">
          As of {formatDay(asOfDate, style)}
        </p>
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-3 border-t border-white/20 pt-4 @md/summary:gap-x-12">
        <div className="min-w-0">
          <dt className="flex items-center gap-2 text-sm">
            <span className="size-2 rounded-full bg-emerald-300" />
            Assets
          </dt>
          <dd className="mt-1 font-semibold wrap-anywhere @md/summary:text-lg">
            <Money value={formatMoney(totals.assetsMinor, totals.currency)} />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="flex items-center gap-2 text-sm">
            <span className="size-2 rounded-full bg-rose-300" />
            Liabilities
          </dt>
          <dd className="mt-1 font-semibold wrap-anywhere @md/summary:text-lg">
            <Money
              value={formatMoney(totals.liabilitiesMinor, totals.currency)}
            />
          </dd>
        </div>
      </dl>
    </section>
  )
}

/* --------------------------------------------------------------------- *
 * Accounts (AC10.1): asset and liability cards with edit + archive.
 * --------------------------------------------------------------------- */

const accountIcons: Record<AccountKind, LucideIcon> = {
  bank: Landmark,
  cash: Banknote,
  investments: TrendingUp,
  property: House,
  loan: HandCoins,
  card: CreditCard,
  other: Wallet,
}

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
  const Icon = accountIcons[account.kind]
  return (
    <li>
      <article aria-labelledby={nameId} className="p-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={`grid size-10 shrink-0 place-items-center rounded-xl ${account.type === 'asset' ? 'bg-success/10 text-success' : 'bg-error/10 text-error'}`}
            >
              <Icon aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0">
              <h3 id={nameId} className="font-medium wrap-anywhere">
                {account.name}
              </h3>
              <p className="text-xs text-base-content/70">
                {ACCOUNT_KIND_LABELS[account.kind]}
              </p>
            </div>
          </div>
          {balance === null ? (
            <span className="text-sm text-base-content/70">No balance yet</span>
          ) : (
            <Money
              value={formatMoney(balance, account.currency)}
              className={`min-w-0 font-semibold wrap-anywhere ${balance < 0 ? 'text-error' : ''}`}
            />
          )}
        </div>
        {account.notes && (
          <p className="mt-2 text-sm text-base-content/70 wrap-anywhere">
            {account.notes}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1">
          <p className="text-xs text-base-content/70">
            {account.lastSnapshotDate
              ? `Last saved ${formatDay(account.lastSnapshotDate, style)}`
              : 'No snapshot yet'}
          </p>
          <div className="flex items-center gap-1">
            <AccountHistoryDialog userId={userId} account={account} />
            <AccountDialog account={account} disabled={busy} onSave={onSave} />
            <ConfirmDialog
              trigger={
                <TooltipButton
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Archive ${account.name}`}
                  disabled={busy}
                  className="btn btn-ghost btn-square btn-sm hover:text-error"
                >
                  <Archive aria-hidden="true" className="size-4" />
                </TooltipButton>
              }
              title="Archive account"
              body={`Archive “${account.name}”? This removes it from current totals and keeps its balance history. You can restore it from Trash.`}
              confirmLabel="Archive account"
              destructive
              onConfirm={onArchive}
            />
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
    <div
      className={`grid items-start gap-5 ${assets.length && liabilities.length ? '@3xl:grid-cols-2' : ''}`}
    >
      {groups.map(
        (group) =>
          group.list.length > 0 && (
            <section
              key={group.title}
              aria-label={group.title}
              className="surface min-w-0"
            >
              <div className="flex items-center gap-2 border-b border-base-300 px-4 py-3 sm:px-5">
                <h2 className="text-lg font-semibold">{group.title}</h2>
                <span className="badge badge-sm border-0 bg-primary/10 text-primary tabular-nums">
                  {group.list.length}
                </span>
              </div>
              <ul className="divide-y divide-base-300/70">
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
    </div>
  )
}

/* --------------------------------------------------------------------- *
 * Chart range + history tables (AC10.4, the chart's visible text table).
 * --------------------------------------------------------------------- */

function RangeSelect({
  current,
  onChange,
}: {
  current: number
  onChange?: (months: number) => void
}) {
  const id = useId()
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="sr-only">
        Range
      </label>
      <select
        id={id}
        className="select select-sm w-auto pr-7"
        value={current}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (next === current) return
          onChange?.(next)
        }}
      >
        {!RANGE_OPTIONS.some((value) => value === current) && (
          <option value={current}>
            {current} {current === 1 ? 'month' : 'months'}
          </option>
        )}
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
    <div className="max-h-96 overflow-auto">
      <table className="table table-sm table-pin-rows [&_td]:text-right [&_td]:whitespace-nowrap [&_th:not(:first-child)]:text-right">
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
                <th className="whitespace-nowrap" scope="row">
                  {formatMonthShort(point.month)}
                </th>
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
                <td className="font-semibold tabular-nums">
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
  snapshots,
  style,
}: {
  snapshots: SnapshotDto[]
  style: ReturnType<typeof useDateFormat>
}) {
  if (snapshots.length === 0) {
    return (
      <p className="mt-3 text-sm text-base-content/60">
        Choose Update balances to save the first snapshot.
      </p>
    )
  }
  return (
    <div className="max-h-96 overflow-auto">
      <table className="table table-sm table-pin-rows [&_td]:text-right [&_td]:whitespace-nowrap [&_th:not(:first-child)]:text-right">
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
