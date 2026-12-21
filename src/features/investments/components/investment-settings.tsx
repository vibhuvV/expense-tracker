import { investmentReviewKey } from '../client/keys'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { formatDay, formatMonthHeading } from '../../../components/format'
import { formatMoney, sumMinor } from '../../../lib/money'
import type { DateFormat } from '../../auth/contracts'
import { getInvestmentReview, saveInvestmentReview } from '../server/functions'

type Preview = Awaited<ReturnType<typeof getInvestmentReview>>
type Props = {
  userId: string
  dateFormat: DateFormat
  refresh: () => Promise<void>
}

export function InvestmentSettings(props: Props) {
  const review = useQuery({
    queryKey: investmentReviewKey(props.userId),
    queryFn: () => getInvestmentReview(),
    refetchOnWindowFocus: false,
  })
  if (review.isError)
    return (
      <button className="btn" onClick={() => void review.refetch()}>
        Retry investment preview
      </button>
    )
  if (!review.data) return <p role="status">Preparing preview…</p>
  return <Review key={review.data.token} {...props} data={review.data} />
}

function Review({ data, dateFormat, refresh }: Props & { data: Preview }) {
  const client = useQueryClient()
  const [excluded, setExcluded] = useState(
    () => new Set(data.rows.filter((r) => !r.selected).map((r) => r.id)),
  )
  const [archive, setArchive] = useState<string[]>([])
  const [message, setMessage] = useState('')
  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      saveInvestmentReview({
        data: enabled
          ? {
              enabled,
              token: data.token,
              excludedIds: [...excluded],
              archiveBudgetIds: archive,
            }
          : { enabled },
      }),
    onSuccess: async () => {
      setMessage('Reporting preferences saved.')
      await refresh()
      await client.invalidateQueries()
    },
  })
  const groups = new Map<string, Preview['rows']>()
  for (const row of data.rows) {
    const key = JSON.stringify([
      row.date.slice(0, 7),
      row.categoryId,
      row.currency,
    ])
    const rows = groups.get(key) ?? []
    rows.push(row)
    groups.set(key, rows)
  }
  return (
    <section className="card bg-base-100 border-base-300 border">
      <div className="card-body gap-4">
        <h2 className="card-title">
          Investment reporting{' '}
          <span className="badge badge-outline">
            {data.enabled ? 'On' : 'Off'}
          </span>
        </h2>
        <p>
          Separate contributions from spending in the app, exports and ChatGPT.
          Savings include contributions. Cash &amp; Bank still deducts cash
          contributions. Unknown payments leave cash flow incomplete.
        </p>
        <p>
          Check each contribution below. Uncheck anything that should count as
          spending. Future entries follow the category flag. Changing a category
          flag leaves confirmed records unchanged.
        </p>
        <fieldset disabled={save.isPending} className="space-y-4">
          <legend className="font-semibold">Monthly preview</legend>
          {!groups.size && <p>No investment entries to review.</p>}
          {Array.from(groups, ([key, rows]) => {
            const first = rows[0]!
            const total = rows.reduce(
              (sum, row) =>
                row.trashed || excluded.has(row.id)
                  ? sum
                  : sumMinor(
                      sum,
                      row.refund ? -row.amountMinor : row.amountMinor,
                    ),
              0,
            )
            return (
              <details
                key={key}
                className="border-base-300 rounded-box border p-3"
              >
                <summary className="cursor-pointer font-medium">
                  {formatMonthHeading(first.date.slice(0, 7))} ·{' '}
                  {first.category} · {formatMoney(total, first.currency)} (
                  {rows.length})
                </summary>
                {rows.map((row) => (
                  <label key={row.id} className="flex items-start gap-3 py-2">
                    <input
                      className="checkbox checkbox-sm"
                      type="checkbox"
                      checked={!excluded.has(row.id)}
                      onChange={(event) => {
                        const next = new Set(excluded)
                        if (event.target.checked) next.delete(row.id)
                        else next.add(row.id)
                        setExcluded(next)
                      }}
                    />
                    <span className="break-words">
                      {formatDay(row.date, dateFormat)} ·{' '}
                      {formatMoney(row.amountMinor, row.currency)} ·{' '}
                      {row.payment === 'card'
                        ? 'Card'
                        : row.payment === 'cash_bank'
                          ? 'Cash & Bank'
                          : 'Unknown payment'}
                      {row.refund ? ' · Refund' : ''}
                      {row.trashed ? ' · In trash (excluded from total)' : ''}
                      {row.notes && ' · ' + row.notes}
                    </span>
                  </label>
                ))}
              </details>
            )
          })}
          <h3 className="font-semibold">
            Recurring rules ({data.rules.length})
          </h3>
          {data.rules.map((rule) => (
            <p key={rule.id}>
              {rule.title} · {rule.category} ·{' '}
              {formatMoney(rule.amountMinor, rule.currency)} · {rule.status}
            </p>
          ))}
          <h3 className="font-semibold">
            Existing budgets ({data.budgets.length})
          </h3>
          {data.budgets.length > 0 && (
            <p>
              Choose any limits to archive. Kept limits apply to spending only.
              Archiving a newer limit may bring an earlier limit back into
              effect.
            </p>
          )}
          {data.budgets.map((b) => (
            <label key={b.id} className="flex gap-2">
              <input
                className="checkbox checkbox-sm"
                type="checkbox"
                checked={archive.includes(b.id)}
                onChange={(event) =>
                  setArchive(
                    event.target.checked
                      ? [...archive, b.id]
                      : archive.filter((id) => id !== b.id),
                  )
                }
              />
              Archive {b.category} · {formatMoney(b.amountMinor, b.currency)}{' '}
              from {formatMonthHeading(b.from.slice(0, 7))}
            </label>
          ))}
          <div className="flex flex-wrap gap-2">
            <button
              className="btn btn-primary"
              onClick={() => save.mutate(true)}
            >
              {data.enabled
                ? 'Save reviewed changes'
                : 'Confirm and enable reporting'}
            </button>
            {data.enabled && (
              <button
                className="btn btn-outline"
                onClick={() => save.mutate(false)}
              >
                Turn off reporting
              </button>
            )}
          </div>
          {data.enabled && (
            <p>
              Turning off restores the earlier calculations. Saved
              classifications and archived budgets stay in place.
            </p>
          )}
        </fieldset>
        {save.isError ? (
          <p role="alert">
            Could not save.{' '}
            <button
              className="link"
              onClick={() =>
                void client.invalidateQueries({
                  queryKey: ['investment-review'],
                })
              }
            >
              Refresh the preview
            </button>{' '}
            and review your selections.
          </p>
        ) : (
          <p role="status">{message}</p>
        )}
      </div>
    </section>
  )
}
