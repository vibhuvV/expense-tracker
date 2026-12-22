import { useInvestmentReporting } from '../../../hooks/use-investment-reporting'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { useId, useState } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import { EmptyState } from '../../../components/empty-state'
import { formatMonthHeading, monthOf } from '../../../components/format'
import { LoadingSkeleton } from '../../../components/loading-skeleton'
import { Money } from '../../../components/money'
import { MonthNav } from '../../../components/month-nav'
import { PageHeader } from '../../../components/page-header'
import { useFlash } from '../../../hooks/use-flash'
import { formatMoney } from '../../../lib/money'
import { getCategoryIcon } from '../../categories/client/appearance'
import { categoriesQuery } from '../../categories/client/queries'
import { BUDGET_STATUS_STYLES } from './budget-status'
import { integerPercent } from '../client/period-form'
import { budgetMonthQuery, invalidateBudgets } from '../client/queries'
import { readBudgetError } from '../client/request-error'
import { setBudgetInput } from '../schema'
import type { BudgetPeriodKind } from '../contracts'
import type {
  BudgetCoverage,
  BudgetProgress,
  UnbudgetedCategory,
} from '../schema'
import { removeBudget, setBudget } from '../server/functions'
import { BudgetDialog } from './budget-dialog'
import { BudgetHistoryDialog } from './budget-history-dialog'

interface BudgetsPageProps {
  userId: string
  /** Server-provided today (route loader) — the month anchor never derives. */
  today: string
  /** The month being viewed (URL default applied by the route). */
  month: string
  onMonthChange: (month: string) => void
}

/**
 * The budgets page (AC8.1–AC8.6): per-category progress for the viewed
 * month with the reason for each status, how much of the month's spending
 * has a budget, the unbudgeted list with one-click set, and set/edit/
 * remove. The month lives in the URL; all mutations go through the
 * feature's server functions with the raw amount string — the contract
 * parses it.
 */
export function BudgetsPage({
  userId,
  today,
  month,
  onMonthChange,
}: BudgetsPageProps) {
  const client = useQueryClient()
  const investmentReporting = useInvestmentReporting()
  const currentMonth = monthOf(today)
  // The service refuses months before the current one (AC8.3): the UI
  // mirrors that by hiding the set/edit affordances for past months.
  const canModify = month >= currentMonth
  const [flashMessage, flash] = useFlash()

  const query = useQuery(budgetMonthQuery(userId, month))
  // The create dialog's category picker (active expense categories) — the
  // page owns the query, the dialog stays a pure view.
  const categories = useQuery(
    categoriesQuery(userId, { kind: 'expense', includeArchived: false }),
  )
  const refresh = () => invalidateBudgets(client, userId)

  const saveBudget = useMutation({
    // The RAW amount strings travel untouched: setBudget's schema parses
    // them into paise exactly once, server-side (ADR-0005). The dialog
    // owns the effective month and period (D5/D6); the one-click set is
    // explicitly monthly so its "Monthly budget" label never lies — an
    // omitted period would silently inherit an older row's rollover.
    mutationFn: async (input: {
      categoryId: string
      amount: string
      month: string
      periodKind: BudgetPeriodKind
      openingCarry?: string
      /** Explicit null CLEARS a stored cap (the dialog emptied its field). */
      carryCap?: string | null
      name: string
    }) =>
      setBudget({
        data: {
          categoryId: input.categoryId,
          amount: input.amount,
          month: input.month,
          periodKind: input.periodKind,
          ...(input.openingCarry !== undefined
            ? { openingCarry: input.openingCarry }
            : {}),
          ...(input.carryCap !== undefined ? { carryCap: input.carryCap } : {}),
        },
      }),
    onSuccess: async (_dto, variables) => {
      await refresh()
      flash(`Budget saved for ${variables.name}.`)
    },
  })

  const removeBudgetRow = useMutation({
    mutationFn: async (input: { categoryId: string; name: string }) => {
      try {
        return await removeBudget({ data: { categoryId: input.categoryId } })
      } catch (error) {
        throw new Error(
          (
            await readBudgetError(
              error,
              'Could not remove the budget. Try again.',
            )
          ).message,
        )
      }
    },
    onSuccess: async (result, variables) => {
      await refresh()
      flash(
        result.removed > 0
          ? `Removed the budget for ${variables.name}.`
          : `${variables.name} had no active budget left.`,
      )
    },
  })

  const busy = saveBudget.isPending || removeBudgetRow.isPending
  const data = query.data
  const pickable =
    categories.data?.filter(
      (category) => !investmentReporting || !category.isInvestment,
    ) ?? []
  const canSetLimit = (categoryId: string) =>
    canModify &&
    (!investmentReporting ||
      pickable.some((category) => category.id === categoryId))

  return (
    <>
      <PageHeader
        title="Budgets"
        description={
          investmentReporting
            ? 'Monthly spending limits per category. Investment contributions are excluded.'
            : 'Monthly limits per category.'
        }
        actions={
          <>
            <MonthNav
              month={month}
              currentMonth={currentMonth}
              onChange={onMonthChange}
            />
            {categories.isError ? (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={categories.isFetching}
                onClick={() => void categories.refetch()}
              >
                Retry loading categories
              </button>
            ) : (
              <BudgetDialog
                month={month}
                currentMonth={currentMonth}
                categories={pickable}
                disabled={busy || !canModify}
                onSave={(draft) =>
                  saveBudget.mutateAsync({
                    ...draft,
                    name:
                      categories.data?.find(
                        (category) => category.id === draft.categoryId,
                      )?.name ?? 'category',
                  })
                }
              />
            )}
          </>
        }
      />

      {query.isPending && (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading budgets…</span>
          <LoadingSkeleton className="h-28 rounded-box" />
          <LoadingSkeleton className="h-28 rounded-box" />
          <LoadingSkeleton className="h-28 rounded-box" />
        </div>
      )}

      {(query.isError || removeBudgetRow.isError) && (
        <div className="alert alert-error flex flex-wrap justify-between text-sm">
          <p role="alert">
            {query.error?.message ?? removeBudgetRow.error?.message}
          </p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetching || busy}
            onClick={() => {
              removeBudgetRow.reset()
              void query.refetch()
            }}
          >
            {query.isError ? 'Try again' : 'Refresh list'}
          </button>
        </div>
      )}

      {data && data.budgets.length === 0 && data.unbudgeted.length === 0 && (
        <EmptyState
          icon={Wallet}
          title={`No budgets for ${formatMonthHeading(month)}`}
          body="Set a monthly limit per expense category and this page tracks your spending against it — press Set budget above. Categories with spending but no budget appear here once you record transactions."
        />
      )}

      {data && (data.budgets.length > 0 || data.unbudgeted.length > 0) && (
        <div className="space-y-8">
          {!canModify && (
            <p className="alert text-sm">
              You are viewing a past month — budgets can only be set or changed
              from {formatMonthHeading(currentMonth)} onward.
            </p>
          )}

          <BudgetCoverage coverage={data.coverage} />

          <section aria-label={`Budgets for ${formatMonthHeading(month)}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Budgets</h2>
              <p className="text-xs text-base-content/60 tabular-nums">
                {data.budgets.length}{' '}
                {data.budgets.length === 1 ? 'category' : 'categories'}
              </p>
            </div>
            {data.budgets.length === 0 ? (
              <p className="mt-3 text-sm text-base-content/60">
                No budgets for this month yet — set one above, or use the
                unbudgeted list below.
              </p>
            ) : (
              <ul className="mt-3 space-y-3">
                {data.budgets.map((budget) => (
                  <BudgetCard
                    key={budget.id}
                    budget={budget}
                    userId={userId}
                    canModify={canSetLimit(budget.categoryId)}
                    busy={busy}
                    month={month}
                    currentMonth={currentMonth}
                    projected={month > currentMonth}
                    onSave={(draft) =>
                      saveBudget.mutateAsync({
                        ...draft,
                        name: budget.categoryName,
                      })
                    }
                    onRemove={async () => {
                      try {
                        await removeBudgetRow.mutateAsync({
                          categoryId: budget.categoryId,
                          name: budget.categoryName,
                        })
                      } catch (error) {
                        return error instanceof Error
                          ? error.message
                          : 'Could not remove the budget.'
                      }
                    }}
                  />
                ))}
              </ul>
            )}
          </section>

          {data.unbudgeted.length > 0 && (
            <section aria-label="Unbudgeted spending">
              <h2 className="text-lg font-semibold">Unbudgeted spending</h2>
              <p className="mt-1 text-sm text-base-content/70">
                Expense categories with spending but no budget this month — type
                a monthly limit to set one in a single step.
              </p>
              <ul className="mt-3 space-y-3">
                {data.unbudgeted.map((category) => (
                  <UnbudgetedRow
                    key={`${category.categoryId}-${category.currency}`}
                    category={category}
                    canSet={canSetLimit(category.categoryId)}
                    pending={
                      saveBudget.isPending &&
                      saveBudget.variables.categoryId === category.categoryId
                    }
                    onSet={async (amount) => {
                      await saveBudget.mutateAsync({
                        categoryId: category.categoryId,
                        amount,
                        month,
                        // The one-click set is the plain monthly budget its
                        // label promises — never an inherited older period.
                        periodKind: 'monthly',
                        name: category.categoryName,
                      })
                    }}
                  />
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

interface BudgetCardProps {
  budget: BudgetProgress
  userId: string
  canModify: boolean
  busy: boolean
  month: string
  /** The current month — the card's edit dialog anchors its options to it. */
  currentMonth: string
  /** True when the viewed month is after the current one (plan §Risks). */
  projected: boolean
  onSave: (value: {
    categoryId: string
    amount: string
    month: string
    periodKind: BudgetPeriodKind
    openingCarry?: string
    carryCap?: string | null
  }) => Promise<unknown>
  /** Return a user-facing error to keep the confirm dialog open. */
  onRemove: () => Promise<void | string>
}

function BudgetCard({
  budget,
  userId,
  canModify,
  busy,
  month,
  currentMonth,
  projected,
  onSave,
  onRemove,
}: BudgetCardProps) {
  const nameId = useId()
  const appearance = getCategoryIcon(budget.categoryIcon)
  const Icon = appearance?.Icon ?? Wallet
  const status = BUDGET_STATUS_STYLES[budget.status]
  const over = budget.status === 'over'
  const atLimit = budget.status === 'at_limit'
  const rollover = budget.periodKind === 'rollover'
  const annual = budget.periodKind === 'annual'
  // A fixed commitment paid exactly to its limit was the plan, not a
  // squeeze: its badge says so (AC8.4).
  const badge =
    atLimit && budget.categoryIsFixed ? 'Paid in full' : status.label
  // The server's reason is printed where the amounts alone do not explain
  // the state: a warning rests on the 80 % line, and "at limit" is neither
  // under nor over. OK and over state themselves ("₹X left", "Over by ₹X").
  const showReason = budget.status === 'warning' || atLimit

  return (
    <li>
      <article
        aria-labelledby={nameId}
        data-status={budget.status}
        className={`surface p-4 sm:p-5 ${status.row}`}
      >
        <div className="flex items-start gap-3">
          <div className="relative grid size-10 shrink-0 place-items-center rounded-full bg-base-200 text-base-content">
            <Icon aria-hidden="true" className="size-5" />
            <span
              aria-hidden="true"
              style={{ backgroundColor: budget.categoryColor }}
              className="absolute right-0 bottom-0 size-3 rounded-full ring-2 ring-base-100"
            />
            <span className="sr-only">
              Icon: {appearance?.label ?? budget.categoryIcon}; color:{' '}
              {budget.categoryColor}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={nameId} className="font-medium wrap-anywhere">
                {budget.categoryName}
              </h3>
              <span className={`badge badge-sm ${status.badge}`}>{badge}</span>
              {/* Plan §Risks: a future month's allowance is a projection —
                  it assumes no further spend. */}
              {projected && (
                <span className="badge badge-sm badge-ghost">Projected</span>
              )}
            </div>
            {/* The browser clamps the fill when spent passes the budget —
                the ratio never becomes client-side float math. */}
            <progress
              className={`progress mt-2 h-2 ${status.bar}`}
              value={budget.spentMinor}
              max={budget.budgetMinor}
              aria-label={`Budget used for ${budget.categoryName}`}
            />
            {/* BUD-01 (AC8.9): a rollover month names the allowance's parts
                — the wire's base, carry-in and allowance, printed as-is. */}
            {rollover && (
              <p className="mt-2 text-sm text-base-content/80">
                <Money
                  value={formatMoney(budget.baseMinor, budget.currency)}
                  className="font-medium"
                />{' '}
                this month +{' '}
                <Money
                  value={formatMoney(budget.carryInMinor, budget.currency)}
                  className="font-medium"
                />{' '}
                carried in ={' '}
                <Money
                  value={formatMoney(budget.budgetMinor, budget.currency)}
                />{' '}
                allowance
              </p>
            )}
            <div
              className={`${rollover ? 'mt-1' : 'mt-2'} flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm`}
            >
              {annual ? (
                <span className="text-base-content/80">
                  <Money
                    value={formatMoney(budget.spentMinor, budget.currency)}
                    className="font-medium"
                  />{' '}
                  of{' '}
                  <Money
                    value={formatMoney(budget.budgetMinor, budget.currency)}
                  />{' '}
                  used this year · {budget.annualMonthsElapsed ?? 1} of 12
                  months elapsed
                </span>
              ) : (
                <span className="text-base-content/80">
                  Spent{' '}
                  <Money
                    value={formatMoney(budget.spentMinor, budget.currency)}
                    className="font-medium"
                  />{' '}
                  of{' '}
                  <Money
                    value={formatMoney(budget.budgetMinor, budget.currency)}
                  />
                </span>
              )}
              {atLimit ? (
                <span className="text-base-content/60">
                  Fully used — nothing over
                </span>
              ) : over ? (
                rollover ? (
                  <span className="font-medium text-error">
                    <Money
                      value={formatMoney(
                        -budget.remainingMinor,
                        budget.currency,
                      )}
                    />{' '}
                    over — nothing carries to next month
                  </span>
                ) : (
                  <span className="font-medium text-error">
                    Over by{' '}
                    <Money
                      value={formatMoney(
                        -budget.remainingMinor,
                        budget.currency,
                      )}
                    />
                  </span>
                )
              ) : rollover ? (
                <span className="text-base-content/60">
                  <Money
                    value={formatMoney(budget.remainingMinor, budget.currency)}
                  />{' '}
                  left ·{' '}
                  {/* A cap can clip what actually flows on (AC8.7): say so
                      with the wire's carry-out, never recomputed here. */}
                  {(budget.carriesOutMinor ?? budget.remainingMinor) <
                  budget.remainingMinor ? (
                    <>
                      <Money
                        value={formatMoney(
                          budget.carriesOutMinor ?? 0,
                          budget.currency,
                        )}
                      />{' '}
                      carries forward (capped)
                    </>
                  ) : (
                    'carries forward'
                  )}
                </span>
              ) : (
                <span className="text-base-content/60">
                  <Money
                    value={formatMoney(budget.remainingMinor, budget.currency)}
                  />{' '}
                  left
                </span>
              )}
            </div>
            {annual && (
              <p className="mt-1 text-sm text-base-content/70">
                About{' '}
                <Money
                  value={formatMoney(
                    budget.monthlyFundingMinor ?? 0,
                    budget.currency,
                  )}
                  className="font-medium"
                />{' '}
                a month ·{' '}
                {integerPercent(budget.spentMinor, budget.budgetMinor)}% used ·{' '}
                {integerPercent(budget.annualMonthsElapsed ?? 0, 12)}% of the
                year elapsed
              </p>
            )}
            {rollover && (
              <p className="mt-1 text-xs text-base-content/60">
                Carried allowance is permission to spend, not money set aside.
              </p>
            )}
            {projected && (
              <p className="mt-1 text-xs text-base-content/60">
                Projected — the allowance assumes no further spend.
              </p>
            )}
            {showReason && (
              <p className="mt-1 text-sm text-base-content/70">
                {budget.reason}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <BudgetHistoryDialog userId={userId} budget={budget} />
            {canModify && (
              <BudgetDialog
                budget={budget}
                month={month}
                currentMonth={currentMonth}
                disabled={busy}
                onSave={onSave}
              />
            )}
            <ConfirmDialog
              trigger={
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Remove ${budget.categoryName} budget`}
                  aria-disabled={busy}
                  className="btn btn-ghost btn-sm"
                >
                  Remove
                </button>
              }
              title="Remove budget"
              body={`Remove the budget for “${budget.categoryName}”? Past months keep their history.`}
              confirmLabel="Remove budget"
              onConfirm={onRemove}
            />
          </div>
        </div>
      </article>
    </li>
  )
}

/**
 * AC8.5: how much of the month's spending has a budget, per currency — the
 * server's coverage figure, printed to one decimal. A currency with no
 * share to report (nothing spent, or a net-refund month) prints no line.
 * Under it, the rule readers most often get wrong: budgets count
 * consumption only.
 */
function BudgetCoverage({ coverage }: { coverage: BudgetCoverage[] }) {
  const lines = coverage.filter((entry) => entry.coveredPercent !== null)
  return (
    <div className="space-y-1 text-sm text-base-content/80">
      {lines.map((entry) => {
        const covered = entry.coveredPercent ?? 0
        // The month's spending, when it is a number money can print: two
        // safe parts can still add up past the safe-integer range.
        const spendingMinor = entry.budgetedMinor + entry.unbudgetedMinor
        const ofSpending = Number.isSafeInteger(spendingMinor) ? (
          <>
            {' ('}
            <Money
              value={formatMoney(entry.budgetedMinor, entry.currency)}
              className="font-medium"
            />{' '}
            of <Money value={formatMoney(spendingMinor, entry.currency)} />)
          </>
        ) : null
        return (
          <p key={entry.currency}>
            Budgets cover {(covered * 100).toFixed(1)}% of this month's spending
            {ofSpending}.
            {/* Nothing unbudgeted: the sentence ends at the share. */}
            {entry.unbudgetedMinor > 0 ? (
              <>
                {' '}
                <Money
                  value={formatMoney(entry.unbudgetedMinor, entry.currency)}
                  className="font-medium"
                />{' '}
                has no budget.
              </>
            ) : null}
          </p>
        )
      })}
      <p className="text-base-content/60">
        Budgets track consumption only. Investment contributions and card
        repayments are never counted.
      </p>
    </div>
  )
}

interface UnbudgetedRowProps {
  category: UnbudgetedCategory
  /** False in past months: the service refuses budget changes for them. */
  canSet: boolean
  pending: boolean
  onSet: (amount: string) => Promise<void>
}

/**
 * AC8.5: one-click set — a labelled inline amount next to the category's
 * month-to-date spend. The input validates against the contract's own
 * amount field (the same messages as every other amount field); the raw
 * string is handed to the page's setBudget mutation.
 */
function UnbudgetedRow({
  category,
  canSet,
  pending,
  onSet,
}: UnbudgetedRowProps) {
  const id = useId()
  const [amount, setAmount] = useState('')
  const [error, setError] = useState<string>()
  const appearance = getCategoryIcon(category.categoryIcon)
  const Icon = appearance?.Icon ?? Wallet

  const submit = async () => {
    // Validate the raw string against the contract (checks + messages,
    // no transform) before it leaves the browser.
    const parsed = setBudgetInput.shape.amount.in.safeParse(amount)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter an amount.')
      return
    }
    setError(undefined)
    try {
      await onSet(amount)
      setAmount('')
    } catch {
      // Server refusals (e.g. past months) surface through the page-level
      // mutation error alert; keep the typed value for correction.
    }
  }

  return (
    <li>
      <article aria-labelledby={`${id}-name`} className="surface p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative grid size-10 shrink-0 place-items-center rounded-full bg-base-200 text-base-content">
              <Icon aria-hidden="true" className="size-5" />
              <span
                aria-hidden="true"
                style={{ backgroundColor: category.categoryColor }}
                className="absolute right-0 bottom-0 size-3 rounded-full ring-2 ring-base-100"
              />
              <span className="sr-only">
                Icon: {appearance?.label ?? category.categoryIcon}; color:{' '}
                {category.categoryColor}
              </span>
            </div>
            <div className="min-w-0">
              <h3 id={`${id}-name`} className="font-medium wrap-anywhere">
                {category.categoryName}
              </h3>
              <p className="mt-0.5 text-sm text-base-content/60">
                Spent so far{' '}
                <Money
                  value={formatMoney(category.spentMinor, category.currency)}
                  className="font-medium text-base-content"
                />
              </p>
            </div>
          </div>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <div className="space-y-1">
              <label
                htmlFor={`${id}-amount`}
                className="block text-xs font-medium text-base-content/70"
              >
                Monthly budget for {category.categoryName}
              </label>
              <div className="relative">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-sm text-base-content/60"
                >
                  ₹
                </span>
                <input
                  id={`${id}-amount`}
                  className="input w-36 pl-8 tabular-nums"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="e.g. 5,000"
                  value={amount}
                  disabled={!canSet}
                  aria-invalid={!!error}
                  aria-describedby={error ? `${id}-amount-error` : undefined}
                  onChange={(event) => {
                    if (error) setError(undefined)
                    setAmount(event.target.value)
                  }}
                />
              </div>
            </div>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={pending || !canSet}
            >
              {pending && (
                <span
                  className="loading loading-spinner size-4"
                  aria-hidden="true"
                />
              )}
              Set budget
            </button>
          </form>
        </div>
        {error && (
          <p
            id={`${id}-amount-error`}
            role="alert"
            className="field-msg-fade mt-2 text-sm text-error"
          >
            {error}
          </p>
        )}
      </article>
    </li>
  )
}
