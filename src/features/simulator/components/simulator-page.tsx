import { useInvestmentReporting } from '../../../hooks/use-investment-reporting'
import { useId } from 'react'
import { useForm } from '@tanstack/react-form'
import { FlaskConical } from 'lucide-react'

import { EmptyState } from '../../../components/empty-state'
import { PageHeader } from '../../../components/page-header'
import { formatMoney } from '../../../lib/money'
import {
  PROJECTION_TOO_LARGE_MESSAGE,
  simulate,
  type SimulationResult,
} from '../logic'
import {
  DEFAULT_SIMULATOR_INPUT,
  optionalAmountInput,
  simulatorInputSchema,
  type SimulatorDraft,
} from '../schema'
import { SimulatorChartCard } from './simulator-chart'

/**
 * What-if simulator page (AC15.1–AC15.3). Purely client-side: TanStack Form
 * holds the raw draft, the feature contract validates it, and the pure
 * engine recomputes on every VALID change — no server functions, no query
 * cache, nothing saved (AC15.3). Validation follows the transaction dialog's
 * pattern: field-level validators use the contract schema's `.in` halves
 * (checks + messages, no transforms) so TanStack never swaps the raw draft
 * for parsed output; the projection runs its own safeParse.
 */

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

/** Label, input, optional hint and a line-height-stable error slot. */
function TextField({
  id,
  label,
  value,
  error,
  hint,
  inputMode = 'decimal',
  placeholder,
  onBlur,
  onChange,
}: {
  id: string
  label: string
  value: string
  error?: string
  hint?: string
  inputMode?: 'decimal' | 'numeric'
  placeholder?: string
  onBlur: () => void
  onChange: (value: string) => void
}) {
  const errorId = `${id}-error`
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="text"
        className="input w-full tabular-nums"
        inputMode={inputMode}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        aria-invalid={!!error}
        aria-describedby={error ? errorId : hint ? `${id}-hint` : undefined}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint && !error && (
        <p id={`${id}-hint`} className="text-xs text-base-content/60">
          {hint}
        </p>
      )}
      {/* The slot always keeps its line height so fields never jump (the
          transaction dialog's field-msg-fade pattern). */}
      <p
        id={errorId}
        role={error ? 'alert' : undefined}
        className="field-msg-fade min-h-5 text-sm text-error"
      >
        {error}
      </p>
    </div>
  )
}

function StatTile({
  label,
  value,
  emphasis = false,
}: {
  label: string
  value: string
  emphasis?: boolean
}) {
  return (
    <div
      className={`rounded-box border p-4 ${
        emphasis ? 'border-primary/40 bg-primary/5' : 'border-base-300'
      }`}
    >
      <dt className="text-xs text-base-content/60">{label}</dt>
      <dd
        className={`mt-1 text-base font-semibold tabular-nums sm:text-lg ${
          emphasis ? 'text-primary' : ''
        }`}
      >
        {value}
      </dd>
    </div>
  )
}

/**
 * The five outputs (AC15.2): four headline numbers plus the yearly table,
 * with the chart beside them. Renders the empty state while any input is
 * invalid, and the engine's own error message if a projection would leave
 * the exact-integer range.
 */
function Projection({ raw }: { raw: SimulatorDraft }) {
  const parsed = simulatorInputSchema.safeParse(raw)
  if (!parsed.success) {
    return (
      <EmptyState
        icon={FlaskConical}
        title="Waiting for valid numbers"
        body="Fix the highlighted inputs — the projection updates the moment every field is valid."
      />
    )
  }

  let result: SimulationResult
  try {
    result = simulate(parsed.data)
  } catch (error) {
    return (
      <div role="alert" className="alert alert-error text-sm">
        {error instanceof RangeError
          ? error.message
          : PROJECTION_TOO_LARGE_MESSAGE}
      </div>
    )
  }

  const inr = (minor: number) => formatMoney(minor, 'INR')

  return (
    <div className="space-y-6">
      {/* A named region so the headline numbers stay queryable past the
          yearly table and the chart's hidden one (same amounts appear in
          all three). */}
      <section aria-label="Projection summary">
        <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {/* The order mirrors AC15.2: corpus, real corpus, invested, growth. */}
          <StatTile
            label="Nominal corpus"
            value={inr(result.corpusMinor)}
            emphasis
          />
          <StatTile
            label="Real corpus (today’s rupees)"
            value={inr(result.realCorpusMinor)}
          />
          <StatTile label="Total invested" value={inr(result.investedMinor)} />
          <StatTile label="Growth" value={inr(result.growthMinor)} />
        </dl>
      </section>

      <SimulatorChartCard result={result} />

      <section
        aria-label="Year-by-year projection"
        className="rounded-box border border-base-300 p-4"
      >
        <h2 className="text-sm font-semibold">Year by year</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="table table-sm">
            <caption className="sr-only">
              Year-by-year projection with amounts invested, corpus value,
              today's-rupees value and growth at each year end.
            </caption>
            <thead>
              <tr>
                <th scope="col">Year</th>
                <th scope="col" className="text-right">
                  Invested to date
                </th>
                <th scope="col" className="text-right">
                  Nominal corpus
                </th>
                <th scope="col" className="text-right">
                  Real (today’s ₹)
                </th>
                <th scope="col" className="text-right">
                  Growth to date
                </th>
              </tr>
            </thead>
            <tbody>
              {result.years.map((row) => (
                <tr key={row.year}>
                  <th scope="row">{row.year}</th>
                  <td className="text-right tabular-nums whitespace-nowrap">
                    {inr(row.investedMinor)}
                  </td>
                  <td className="text-right tabular-nums whitespace-nowrap">
                    {inr(row.nominalMinor)}
                  </td>
                  <td className="text-right tabular-nums whitespace-nowrap">
                    {inr(row.realMinor)}
                  </td>
                  <td className="text-right tabular-nums whitespace-nowrap">
                    {inr(row.growthMinor)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

export function SimulatorPage() {
  const investmentReporting = useInvestmentReporting()
  const id = useId()
  const form = useForm({
    defaultValues: DEFAULT_SIMULATOR_INPUT,
  })

  return (
    <>
      <PageHeader
        title="What-if simulator"
        description="Mix a monthly saving, a lump sum and a return to see where a plan could land."
      />

      <div role="note" className="alert alert-info mb-6 text-sm">
        <span>
          <strong>Illustration only — not financial advice.</strong> Numbers
          update as you type and nothing is saved.
          {investmentReporting &&
            ' Dashboard savings already include investments. Count each contribution once when entering your monthly saving.'}
        </span>
      </div>

      <div className="space-y-6">
        <section
          aria-label="Assumptions"
          className="rounded-box border border-base-300 p-4"
        >
          <h2 className="sr-only">Assumptions</h2>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2 xl:grid-cols-3">
            <form.Field
              name="monthlySaving"
              validators={{
                onBlur: simulatorInputSchema.shape.monthlySaving.in,
              }}
            >
              {(field) => (
                <TextField
                  id={`${id}-monthly-saving`}
                  label="Monthly saving"
                  placeholder="e.g. 10,000"
                  value={field.state.value}
                  error={fieldError(field.state.meta.errors)}
                  onBlur={field.handleBlur}
                  onChange={field.handleChange}
                />
              )}
            </form.Field>

            <form.Field
              name="lumpSum"
              validators={{
                onBlur: optionalAmountInput,
              }}
            >
              {(field) => (
                <TextField
                  id={`${id}-lump-sum`}
                  label="One-time lump sum (optional)"
                  placeholder="e.g. 5,00,000"
                  value={field.state.value}
                  error={fieldError(field.state.meta.errors)}
                  onBlur={field.handleBlur}
                  onChange={field.handleChange}
                />
              )}
            </form.Field>

            <form.Field
              name="years"
              validators={{ onBlur: simulatorInputSchema.shape.years.in }}
            >
              {(field) => (
                <TextField
                  id={`${id}-years`}
                  label="Years"
                  inputMode="numeric"
                  placeholder="e.g. 10"
                  value={field.state.value}
                  error={fieldError(field.state.meta.errors)}
                  onBlur={field.handleBlur}
                  onChange={field.handleChange}
                />
              )}
            </form.Field>

            <form.Field
              name="annualReturnBps"
              validators={{
                onBlur: simulatorInputSchema.shape.annualReturnBps.in,
              }}
            >
              {(field) => (
                <TextField
                  id={`${id}-annual-return`}
                  label="Expected annual return (%)"
                  placeholder="e.g. 12.5"
                  value={field.state.value}
                  error={fieldError(field.state.meta.errors)}
                  onBlur={field.handleBlur}
                  onChange={field.handleChange}
                />
              )}
            </form.Field>

            <form.Field
              name="inflationBps"
              validators={{
                onBlur: simulatorInputSchema.shape.inflationBps.in,
              }}
            >
              {(field) => (
                <TextField
                  id={`${id}-inflation`}
                  label="Inflation (%)"
                  placeholder="e.g. 6"
                  value={field.state.value}
                  error={fieldError(field.state.meta.errors)}
                  onBlur={field.handleBlur}
                  onChange={field.handleChange}
                />
              )}
            </form.Field>

            <form.Field
              name="annualStepUpBps"
              validators={{
                onBlur: simulatorInputSchema.shape.annualStepUpBps.in,
              }}
            >
              {(field) => (
                <TextField
                  id={`${id}-annual-step-up`}
                  label="Annual step-up (%)"
                  placeholder="e.g. 10"
                  hint="How much more you save each year than the last."
                  value={field.state.value}
                  error={fieldError(field.state.meta.errors)}
                  onBlur={field.handleBlur}
                  onChange={field.handleChange}
                />
              )}
            </form.Field>
          </div>
        </section>

        <form.Subscribe selector={(state) => state.values}>
          {(values) => <Projection raw={values} />}
        </form.Subscribe>
      </div>
    </>
  )
}
