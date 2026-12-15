/**
 * What-if simulator engine (task 8.3, AC15.1–AC15.3) — PURE and
 * framework-free: no React, no TanStack, no Date, no randomness, no I/O.
 * Identical input always produces the identical result (phase acceptance:
 * "the simulator gives identical output for identical input"), and the
 * plain-Vitest unit project runs it (Architecture §10).
 *
 * Algorithm — month-by-month integer simulation, every amount in paise:
 *
 * 1. The lump sum is added BEFORE month 1, so it earns interest in month 1.
 * 2. Each month m = 1…12 × years:
 *      interest = round_half_up(balance × annualReturnBps ÷ 120000)
 *    annualReturnBps ÷ 10000 is the annual rate; ÷ 12 makes it monthly, and
 *    the combined divisor 120000 keeps every step integer. Interest applies
 *    BEFORE the month's contribution — end-of-month contributions, an
 *    ordinary annuity, the P × ((1+i)^n − 1) ÷ i closed form the tests quote.
 * 3. The step-up raises the contribution at each 12-month boundary
 *    (months 13, 25, …):
 *      contribution += round_half_up(contribution × annualStepUpBps ÷ 10000)
 * 4. Each year end records a row: invested to date (lump sum + every
 *    contribution), nominal corpus, growth (nominal − invested) and the real
 *    corpus deflated to today's rupees with ONE float step:
 *      real = round_half_up(nominal ÷ (1 + inflationBps ÷ 10000)^year)
 *    Architecture §5 permits float ratios; the quotient is rounded once for
 *    the result and never accumulated, so no drift compounds across years.
 *
 * Rounding is half-up everywhere (a remainder at or past half the divisor
 * rounds up), computed with quotient/remainder splits so no intermediate
 * exceeds 2^53. A projection that would leave the safe integer range throws
 * RangeError — it refuses to drift rather than lie (the UI shows the message
 * as the page's error state).
 */
import type { SimulatorInput } from './schema'

export const PROJECTION_TOO_LARGE_MESSAGE =
  'The projection grows too large to compute exactly. Try smaller amounts or fewer years.'

const MONTHS_PER_YEAR = 12
/** 100 % in basis points (the insights thresholds' convention). */
const BPS_PER_UNIT = 10_000
/**
 * balance × annualReturnBps ÷ 120000 = balance × (annual rate) ÷ 12, as a
 * single integer division — the monthly interest in paise.
 */
const MONTHLY_INTEREST_DIVISOR = 120_000

/**
 * round_half_up(amount × bps ÷ divisor), split into whole and remainder
 * products so the largest intermediate stays ≤ ~7.5e14 (far below 2^53) for
 * any schema-legal input: amount ≤ MAX_AMOUNT_MINOR ≈ 9e15, bps ≤ 10⁴.
 * A final safe-integer check is defence in depth, mirroring sumMinor().
 */
function roundHalfUpScaled(
  amountMinor: number,
  bps: number,
  divisor: number,
): number {
  if (bps === 0 || amountMinor === 0) return 0
  const whole = Math.floor(amountMinor / divisor) * bps
  const remainderProduct = (amountMinor % divisor) * bps
  let result = whole + Math.floor(remainderProduct / divisor)
  // Half-up: a remainder at or past half the divisor rounds the paise up.
  if ((remainderProduct % divisor) * 2 >= divisor) result += 1
  if (!Number.isSafeInteger(result)) {
    throw new RangeError(PROJECTION_TOO_LARGE_MESSAGE)
  }
  return result
}

/**
 * Nominal paise → today's rupees: one Math.pow division, rounded half-up
 * (Math.round rounds .5 up on positives). Zero inflation is the identity —
 * the zero-return/zero-inflation cases then hold by exact equality.
 */
function deflateToTodayMinor(
  nominalMinor: number,
  inflationBps: number,
  year: number,
): number {
  if (inflationBps === 0) return nominalMinor
  return Math.round(
    nominalMinor / Math.pow(1 + inflationBps / BPS_PER_UNIT, year),
  )
}

/** One year-end row of the projection table (AC15.2). */
export interface SimulatorYearRow {
  /** 1-based year number. */
  year: number
  /** Lump sum + every contribution to date, in paise. */
  investedMinor: number
  /** Balance at the year's last month end, in paise. */
  nominalMinor: number
  /** Nominal deflated to today's rupees, in paise. */
  realMinor: number
  /** Nominal − invested to date, in paise. */
  growthMinor: number
}

/** The deterministic projection (AC15.2) — one object, nothing saved. */
export interface SimulationResult {
  /** Nominal corpus at the horizon (the final year's balance). */
  corpusMinor: number
  /** The final year's corpus in today's rupees. */
  realCorpusMinor: number
  /** Lump sum + every contribution over the whole horizon. */
  investedMinor: number
  /** Corpus − invested. */
  growthMinor: number
  /** One row per projected year, 1…years. */
  years: SimulatorYearRow[]
}

/**
 * Simulates the plan. Takes the PARSED contract output (parse the raw draft
 * with simulatorInputSchema first); `years` must be ≥ 1 (the schema
 * guarantees it — a directly mis-typed call yields one empty-year guard
 * below rather than a wrong number).
 */
export function simulate(input: SimulatorInput): SimulationResult {
  const {
    monthlySaving,
    lumpSum,
    years,
    annualReturnBps,
    inflationBps,
    annualStepUpBps,
  } = input

  let balance = lumpSum // (1) lump sum in before month 1
  let contribution = monthlySaving
  let invested = lumpSum
  const rows: SimulatorYearRow[] = []
  const totalMonths = years * MONTHS_PER_YEAR

  for (let month = 1; month <= totalMonths; month += 1) {
    // (3) the step-up lands on months 13, 25, … — before that year's
    // contributions, never on the very first month.
    if (month > 1 && (month - 1) % MONTHS_PER_YEAR === 0) {
      contribution += roundHalfUpScaled(
        contribution,
        annualStepUpBps,
        BPS_PER_UNIT,
      )
      if (!Number.isSafeInteger(contribution)) {
        throw new RangeError(PROJECTION_TOO_LARGE_MESSAGE)
      }
    }
    // (2) interest on the balance, then the month's contribution.
    balance += roundHalfUpScaled(
      balance,
      annualReturnBps,
      MONTHLY_INTEREST_DIVISOR,
    )
    balance += contribution
    if (!Number.isSafeInteger(balance)) {
      throw new RangeError(PROJECTION_TOO_LARGE_MESSAGE)
    }
    invested += contribution
    if (!Number.isSafeInteger(invested)) {
      throw new RangeError(PROJECTION_TOO_LARGE_MESSAGE)
    }
    if (month % MONTHS_PER_YEAR === 0) {
      const year = month / MONTHS_PER_YEAR
      const realMinor = deflateToTodayMinor(balance, inflationBps, year)
      rows.push({
        year,
        investedMinor: invested,
        nominalMinor: balance,
        realMinor,
        growthMinor: balance - invested,
      })
    }
  }

  const finalRow = rows[rows.length - 1]
  if (!finalRow) {
    // Unreachable for schema-legal input (years ≥ 1 → ≥ 12 months); the
    // guard keeps the return type honest without a non-null assertion.
    throw new RangeError('The simulation produced no years.')
  }

  return {
    corpusMinor: balance,
    realCorpusMinor: finalRow.realMinor,
    investedMinor: invested,
    growthMinor: balance - invested,
    years: rows,
  }
}
