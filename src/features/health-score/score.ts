/**
 * THE financial health score (task 8.4, AC16.1–AC16.3, Architecture §8) —
 * pure, framework-free, and the ONE file that documents the whole formula
 * and every constant. The UI's "How this is calculated" text is rendered
 * from the DTO this function produces; the reasons below are its source.
 *
 * INPUT (HealthScoreInput, schema.ts — assembled by server/queries.ts from
 * existing read models, INR only): the six complete months before the
 * score month as (income, expense) INR paise totals, the score month's
 * fixed-expense total, its budgeted categories with their budgets-feature
 * statuses, the active recurring EXPENSE rules, and the INR net-worth
 * series (signed monthly net, months with data only).
 *
 * THE FORMULA — five published components, weights summing to 100:
 *
 * 1. SAVINGS RATE (40). Window-aggregate savings rate
 *    R = (total income − total expense) ÷ total income over the six
 *    complete months. R ≥ 20% (integer-exact leg: (income − expense) × 5
 *    ≥ income) → 40; R ≤ 0% (income − expense ≤ 0) → 0; linear between
 *    (points = 200 × (income − expense) ÷ income). The window-aggregate
 *    form keeps both boundary legs exact integer cross-multiplications
 *    and is the income-weighted mean of the monthly rates. FEWER THAN SIX
 *    months with any recorded activity, or zero income across the window
 *    → NEUTRAL (half points), reason "Needs N more months of data" /
 *    "Needs recorded income".
 *
 * 2. BUDGET DISCIPLINE (20). This month's budgeted categories, each
 *    scored with the budgets feature's own status: ok or at_limit (used
 *    exactly to its limit — a commitment paid in full is not a failure,
 *    AC16.4) → full credit, warning → half, over → zero. points =
 *    20 × (2×(ok + at_limit) + warning) ÷ (2×budgets). NO budgets at all →
 *    NEUTRAL, reason "Needs a budget".
 *
 * 3. FIXED-COST BURDEN (15). This month's fixed costs F (recurring-
 *    generated or is_fixed categories) against the window's average
 *    monthly income A = window income ÷ 6. Burden ≤ 50% (exact leg:
 *    F × 12 ≤ window income) → 15; ≥ 80% (F × 30 ≥ 4 × window income) →
 *    0; linear between (points = 40 − 300 × F ÷ window income — the
 *    15 × (0.8 − burden)/0.3 line with the 1/6-average folded in).
 *    Same missing-data gate as the savings rate (the divisor is the
 *    window average) → NEUTRAL.
 *
 * 4. SUBSCRIPTION LOAD (10). The subscription-audit replacement (BACKLOG
 *    #39): the active recurring EXPENSE rules' MONTHLY-EQUIVALENT cost C
 *    — weekly × 52/12, monthly × 1, quarterly × 4/12, yearly × 1/12,
 *    each rounded to the nearest paisa with exact integer arithmetic
 *    (monthlyEquivalentMinor below; the weekly factor is the engine's
 *    exact 7-day cadence: 52 posts per 12 months). Load ≤ 10% of the
 *    average monthly income (C × 60 ≤ window income) → 10; ≥ 25%
 *    (C × 24 ≥ window income) → 0; linear between (points = 50 ×
 *    (window income − 24 × C) ÷ (3 × window income)). No rules at all
 *    scores the full 10 (nothing recurring is good), not neutral. Same
 *    missing-data gate as (3) → NEUTRAL.
 *
 * 5. NET-WORTH MOMENTUM (15). Latest INR net L vs the latest series point
 *    B at least six months before it. Change d = L − B: d ≥ ceil(|B|/20)
 *    (≥ +5% of |B|, exact integer leg, sign-safe) → 15; d ≤ −floor(|B|/20)
 *    (≤ −5%) → 0; linear between (points = 7.5 + 150 × d ÷ |B|).
 *    FEWER THAN TWO history points, a span shorter than six months, or a
 *    zero baseline → NEUTRAL.
 *
 * UNIFORM NEUTRALITY RULE: a neutral component scores EXACTLY HALF its
 * maximum (20 / 10 / 7.5 / 5 / 7.5), carries neutral: true, status
 * 'neutral' and a reason stating what is missing ("needs N months") —
 * a brand-new user therefore scores exactly 50. Scored components get
 * status 'ok' at half their maximum or more, 'low' below it.
 *
 * ARITHMETIC (ADR-0005): everything in integer paise / basis-point-style
 * integer legs; every threshold decision is a cross-multiplied integer
 * comparison — never a float `>=` against 0.2 or 0.8 (0.8 is not exactly
 * representable). Only the interpolation INSIDE a band and the display
 * percentages are rationals (exact doubles of safe integers); points are
 * those exact rationals, the UI rounds for display. A product that would
 * leave the safe integer range throws RangeError (sumMinor's philosophy)
 * — reachable only far beyond the amounts parseAmount can produce.
 */
import { shiftMonth } from '../../lib/dates'
import { formatMoney, sumMinor } from '../../lib/money'
import {
  healthScoreInputDto,
  type HealthBudgetStatus,
  type HealthComponent,
  type HealthComponentId,
  type HealthInputRow,
  type HealthScoreDto,
  type HealthScoreInput,
} from './schema'

/**
 * AC16.3: every constant of the formula in one exported object. The
 * component ids/weights appear here in the published order; the input
 * schema pins the window LENGTH and a unit test keeps the two in sync.
 */
export const HEALTH_SCORE = {
  /** Basis points per 100% (naming parity with insights' thresholds). */
  bpsPerUnit: 10_000,
  /** The scoring window: the six COMPLETE months before the score month. */
  windowMonths: 6,
  /** Momentum compares with a point at least this many months back. */
  netWorthLookbackMonths: 6,
  components: {
    savingsRate: {
      id: 'savings-rate',
      label: 'Savings rate',
      maxPoints: 40,
      /** Full credit at ≥ 20% (2000 bps), zero at ≤ 0%. */
      fullBps: 2_000,
      zeroBps: 0,
    },
    budgetDiscipline: {
      id: 'budget-discipline',
      label: 'Budget discipline',
      maxPoints: 20,
    },
    fixedCostBurden: {
      id: 'fixed-cost-burden',
      label: 'Fixed-cost burden',
      maxPoints: 15,
      /** Full credit at ≤ 50% of average income, zero at ≥ 80%. */
      fullBps: 5_000,
      zeroBps: 8_000,
    },
    subscriptionLoad: {
      id: 'subscription-load',
      label: 'Subscription load',
      maxPoints: 10,
      /** Full credit at ≤ 10% of average income, zero at ≥ 25%. */
      fullBps: 1_000,
      zeroBps: 2_500,
    },
    netWorthMomentum: {
      id: 'net-worth-momentum',
      label: 'Net-worth momentum',
      maxPoints: 15,
      /** Full credit at ≥ +5% (500 bps), zero at ≤ −5%. */
      fullBps: 500,
      zeroBps: -500,
    },
  },
  /**
   * Monthly-equivalent conversion: monthly = round(amount × K / 12) with
   * K the number of posts a rule makes in 12 months — weekly 52 (the
   * engine's exact 7-day cadence), monthly 12, quarterly 4, yearly 1.
   */
  monthsDenominator: 12,
  weeklyPostsPerYear: 52,
  monthlyPostsPerYear: 12,
  quarterlyPostsPerYear: 4,
  yearlyPostsPerYear: 1,
} as const

/** A rule frequency, from the input contract. */
type Frequency = HealthScoreInput['rules'][number]['frequency']

/* --------------------------------------------------------------------- *
 * Integer-math helpers (exact, ADR-0005)
 * --------------------------------------------------------------------- */

/** Exact product, throwing when it would leave the safe integer range. */
function mulGuard(a: number, b: number): number {
  const product = a * b
  if (!Number.isSafeInteger(product)) {
    throw new RangeError(
      `health-score multiplication left the safe integer range: ${String(a)} × ${String(b)}`,
    )
  }
  return product
}

/**
 * round((amount × num) ÷ den) in exact integers — the frequency
 * conversion's building block. Splits amount into quotient and remainder
 * so no intermediate exceeds the safe range; throws if the RESULT does
 * (same philosophy as sumMinor: overflow throws, never silently rounds).
 */
export function mulDivRound(amount: number, num: number, den: number): number {
  if (!Number.isSafeInteger(amount) || den <= 0) {
    throw new RangeError(
      'mulDivRound expects a safe integer amount and a positive denominator',
    )
  }
  const whole = Math.floor(amount / den)
  const remainder = amount % den
  const scaled = mulGuard(whole, num) + Math.round((remainder * num) / den)
  if (!Number.isSafeInteger(scaled)) {
    throw new RangeError('The scaled amount left the safe integer range.')
  }
  return scaled
}

/** Smallest integer ≥ n ÷ d — exact (remainder test), never a float ceil. */
function ceilDiv(n: number, d: number): number {
  const quotient = Math.floor(n / d)
  return n % d === 0 ? quotient : quotient + 1
}

/**
 * One active recurring EXPENSE rule's monthly-equivalent cost in paise
 * (the documented conversion — see HEALTH_SCORE and the header): the
 * amount times how many posts the frequency makes in 12 months, divided
 * by 12, rounded to the nearest paisa in exact integers.
 */
export function monthlyEquivalentMinor(
  amountMinor: number,
  frequency: Frequency,
): number {
  const posts = {
    weekly: HEALTH_SCORE.weeklyPostsPerYear,
    monthly: HEALTH_SCORE.monthlyPostsPerYear,
    quarterly: HEALTH_SCORE.quarterlyPostsPerYear,
    yearly: HEALTH_SCORE.yearlyPostsPerYear,
  }[frequency]
  return mulDivRound(amountMinor, posts, HEALTH_SCORE.monthsDenominator)
}

/** '34.5%' — display-only, rounded to one decimal (insights precedent). */
function percent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`
}

/** '+4.2%' / '-1.3%' — display-only, one decimal. */
function signedPercent(ratio: number): string {
  return `${ratio >= 0 ? '+' : '-'}${percent(Math.abs(ratio))}`
}

const INR = 'INR' // iteration 1 is INR-only (BACKLOG #36/#42 stance)

/* --------------------------------------------------------------------- *
 * Component plumbing
 * --------------------------------------------------------------------- */

/** A component before the uniform neutrality/status pass. */
interface ComponentDraft {
  id: HealthComponentId
  points: number
  neutral: boolean
  reason: string
  inputs: HealthInputRow[]
}

function componentSpec(id: HealthComponentId): {
  label: string
  maxPoints: number
} {
  for (const spec of Object.values(HEALTH_SCORE.components)) {
    if (spec.id === id) return { label: spec.label, maxPoints: spec.maxPoints }
  }
  throw new RangeError(`Unknown health component: ${String(id)}`)
}

/**
 * The uniform pass (header): neutral → exactly half the maximum with
 * status 'neutral'; otherwise 'ok' at half the maximum or more, 'low'
 * below. Points are clamped into [0, max] defensively.
 */
function finalize(draft: ComponentDraft): HealthComponent {
  const { label, maxPoints } = componentSpec(draft.id)
  const points = Math.min(maxPoints, Math.max(0, draft.points))
  return {
    id: draft.id,
    label,
    maxPoints,
    points,
    neutral: draft.neutral,
    status: draft.neutral ? 'neutral' : points >= maxPoints / 2 ? 'ok' : 'low',
    reason: draft.reason,
    inputs: draft.inputs,
  }
}

/** The window's shared facts: activity, income total, first/last labels. */
interface WindowFacts {
  /** Months with any recorded income or expense (the data gate). */
  activeMonths: number
  missingMonths: number
  incomeTotal: number
  expenseTotal: number
  firstMonth: string
  lastMonth: string
}

function windowFacts(input: HealthScoreInput): WindowFacts {
  const activeMonths = input.months.filter(
    (month) =>
      month.incomeMinor > 0 || month.expenseMinor !== 0 || month.hasExpenses,
  ).length
  return {
    activeMonths,
    missingMonths: HEALTH_SCORE.windowMonths - activeMonths,
    incomeTotal: sumMinor(...input.months.map((month) => month.incomeMinor)),
    expenseTotal: sumMinor(...input.months.map((month) => month.expenseMinor)),
    firstMonth: input.months[0]?.month ?? input.month,
    lastMonth: input.months[input.months.length - 1]?.month ?? input.month,
  }
}

function monthsReason(facts: WindowFacts): string {
  const missing = facts.missingMonths
  const plural = missing === 1 ? 'month' : 'months'
  return `Needs ${missing} more ${plural} of data — this component scores your last ${HEALTH_SCORE.windowMonths} complete months of income and expenses.`
}

function incomeReason(): string {
  return `Needs recorded income — none of your last ${HEALTH_SCORE.windowMonths} complete months had any income to compare against.`
}

/**
 * The shared missing-data gate for the three income-derived components
 * (savings rate, fixed-cost burden, subscription load): the window must
 * have six months with activity AND a positive income total, or the
 * component is neutral. Returns null when the gate passes.
 */
function incomeGate(
  facts: WindowFacts,
): { reason: string; inputs: HealthInputRow[] } | null {
  if (facts.activeMonths < HEALTH_SCORE.windowMonths) {
    return {
      reason: monthsReason(facts),
      inputs: [
        {
          label: 'Months of data',
          value: `${facts.activeMonths} of ${HEALTH_SCORE.windowMonths}`,
        },
      ],
    }
  }
  if (facts.incomeTotal <= 0) {
    return { reason: incomeReason(), inputs: [] }
  }
  return null
}

/* --------------------------------------------------------------------- *
 * 1. Savings rate (40)
 * --------------------------------------------------------------------- */
function savingsRateComponent(input: HealthScoreInput): ComponentDraft {
  const component = HEALTH_SCORE.components.savingsRate
  const maxPoints = component.maxPoints
  const fullShare = component.fullBps / HEALTH_SCORE.bpsPerUnit // 20%
  const facts = windowFacts(input)
  const gate = incomeGate(facts)
  const savings = sumMinor(facts.incomeTotal, -facts.expenseTotal)
  const rate = facts.incomeTotal > 0 ? savings / facts.incomeTotal : null
  const inputs: HealthInputRow[] = [
    ...(gate?.inputs ?? []),
    {
      label: `Income, ${facts.firstMonth} to ${facts.lastMonth}`,
      value: formatMoney(facts.incomeTotal, INR),
    },
    {
      label: `Expenses, ${facts.firstMonth} to ${facts.lastMonth}`,
      value: formatMoney(facts.expenseTotal, INR),
    },
    { label: 'Savings rate', value: rate === null ? '—' : percent(rate) },
  ]
  if (gate) {
    return {
      id: component.id,
      points: maxPoints / 2,
      neutral: true,
      reason: gate.reason,
      inputs,
    }
  }
  const rateText = percent(rate as number)

  // Exact legs: ≥ 20% ⇔ savings × 5 ≥ income; ≤ 0% ⇔ savings ≤ 0.
  if (
    mulGuard(savings, HEALTH_SCORE.bpsPerUnit / component.fullBps) >=
    facts.incomeTotal
  ) {
    return {
      id: component.id,
      points: maxPoints,
      neutral: false,
      reason: `Your savings rate over the last ${HEALTH_SCORE.windowMonths} complete months was ${rateText} — ${percent(fullShare)} or more earns the full ${maxPoints} points.`,
      inputs,
    }
  }
  if (savings <= 0) {
    return {
      id: component.id,
      points: 0,
      neutral: false,
      reason: `Your savings rate over the last ${HEALTH_SCORE.windowMonths} complete months was ${rateText} — ${percent(component.zeroBps / HEALTH_SCORE.bpsPerUnit)} or less earns none of the ${maxPoints} points.`,
      inputs,
    }
  }
  // Linear between: 40 × rate ÷ 20%.
  return {
    id: component.id,
    points: (maxPoints * savings) / (fullShare * facts.incomeTotal),
    neutral: false,
    reason: `Your savings rate over the last ${HEALTH_SCORE.windowMonths} complete months was ${rateText} — points are linear between ${percent(component.zeroBps / HEALTH_SCORE.bpsPerUnit)} (zero) and ${percent(fullShare)} (the full ${maxPoints}).`,
    inputs,
  }
}

/* --------------------------------------------------------------------- *
 * 2. Budget discipline (20)
 * --------------------------------------------------------------------- */
function budgetDisciplineComponent(input: HealthScoreInput): ComponentDraft {
  const component = HEALTH_SCORE.components.budgetDiscipline
  const maxPoints = component.maxPoints
  // One bucket per budget status (the satisfies keeps a new status from
  // landing uncounted); the literal type keeps indexed access defined.
  const counts = {
    ok: 0,
    at_limit: 0,
    warning: 0,
    over: 0,
  } satisfies Record<HealthBudgetStatus['status'], number>
  for (const budget of input.budgets) counts[budget.status] += 1
  // On track = earning full credit: still under the limit, or used exactly
  // to it (AC16.4 — a commitment paid in full is not a failure).
  const onTrack = counts.ok + counts.at_limit
  const inputs: HealthInputRow[] = [
    { label: 'Budgets on track', value: String(onTrack) },
    { label: 'At limit', value: String(counts.at_limit) },
    { label: 'Budgets in warning', value: String(counts.warning) },
    { label: 'Over budget', value: String(counts.over) },
  ]

  if (input.budgets.length === 0) {
    return {
      id: component.id,
      points: maxPoints / 2,
      neutral: true,
      reason:
        'Needs a budget — set a monthly limit for at least one expense category to score budget discipline.',
      inputs,
    }
  }

  // Half-point scale: ok and at_limit = 2 half-points, warning = 1, over = 0.
  const halfPoints = 2 * onTrack + counts.warning
  const maxHalfPoints = 2 * input.budgets.length
  const statusText = [
    `${onTrack} of ${input.budgets.length} budget${input.budgets.length === 1 ? '' : 's'} on track`,
    counts.warning > 0 ? `${counts.warning} in warning` : '',
    counts.over > 0 ? `${counts.over} over budget` : '',
  ]
    .filter(Boolean)
    .join(', ')
  // The at-limit rule is spelled out only when it changed the result.
  const atLimitNote =
    counts.at_limit > 0
      ? ' A budget used exactly to its limit counts as on track.'
      : ''
  return {
    id: component.id,
    points: (maxPoints * halfPoints) / maxHalfPoints,
    neutral: false,
    reason: `${statusText} — each on-track budget earns full credit, a warning half, an over budget none.${atLimitNote}`,
    inputs,
  }
}

/* --------------------------------------------------------------------- *
 * Shared band for the two burden components: full credit at or below a
 * low boundary, zero at or above a high one, linear in between. Both
 * boundaries are cross-multiplied integer legs against the window
 * income total T (the average is T/6, folded into the constants).
 * --------------------------------------------------------------------- */
interface BurdenBand {
  maxPoints: number
  /** Full when value × fullNum ≤ windowIncome × fullDen. */
  fullNum: number
  fullDen: number
  /** Zero when value × zeroNum ≥ windowIncome × zeroDen. */
  zeroNum: number
  zeroDen: number
  /** Exact interpolation between the boundaries (in-band only). */
  between: (value: number, windowIncome: number) => number
}

function burdenComponent(
  id: HealthComponentId,
  value: number,
  facts: WindowFacts,
  band: BurdenBand,
  explain: (share: number, points: number) => string,
  inputs: HealthInputRow[],
): ComponentDraft {
  const windowIncome = facts.incomeTotal
  // The share (display only): value against the 1/6-window average.
  const share = (HEALTH_SCORE.windowMonths * value) / windowIncome
  if (mulGuard(value, band.fullNum) <= mulGuard(windowIncome, band.fullDen)) {
    return {
      id,
      points: band.maxPoints,
      neutral: false,
      reason: explain(share, band.maxPoints),
      inputs,
    }
  }
  if (mulGuard(value, band.zeroNum) >= mulGuard(windowIncome, band.zeroDen)) {
    return { id, points: 0, neutral: false, reason: explain(share, 0), inputs }
  }
  return {
    id,
    points: band.between(value, windowIncome),
    neutral: false,
    reason: explain(share, band.between(value, windowIncome)),
    inputs,
  }
}

/* --------------------------------------------------------------------- *
 * 3. Fixed-cost burden (15)
 * --------------------------------------------------------------------- */
function fixedCostBurdenComponent(input: HealthScoreInput): ComponentDraft {
  const component = HEALTH_SCORE.components.fixedCostBurden
  const maxPoints = component.maxPoints
  const facts = windowFacts(input)
  const gate = incomeGate(facts)
  const averageIncome = facts.incomeTotal / HEALTH_SCORE.windowMonths
  const share =
    facts.incomeTotal > 0
      ? (HEALTH_SCORE.windowMonths * input.fixedCostMinor) / facts.incomeTotal
      : 0
  const inputs: HealthInputRow[] = [
    ...(gate?.inputs ?? []),
    {
      label: 'Fixed costs this month',
      value: formatMoney(input.fixedCostMinor, INR),
    },
    {
      label: 'Average monthly income (6 months)',
      // Shown to the nearest paisa; the score itself uses the exact
      // cross-multiplied legs below, never this rounded display value.
      value: formatMoney(Math.round(averageIncome), INR),
    },
    {
      label: 'Fixed-cost share',
      value: facts.incomeTotal > 0 ? percent(share) : '—',
    },
  ]
  if (gate) {
    return {
      id: component.id,
      points: maxPoints / 2,
      neutral: true,
      reason: gate.reason,
      inputs,
    }
  }
  const fullShare = component.fullBps / HEALTH_SCORE.bpsPerUnit // 50%
  const zeroShare = component.zeroBps / HEALTH_SCORE.bpsPerUnit // 80%
  return burdenComponent(
    component.id,
    input.fixedCostMinor,
    facts,
    {
      maxPoints,
      fullNum: 12, // F × 12 ≤ T ⇔ F ≤ (T/6) / 2 (burden ≤ 50%)
      fullDen: 1,
      zeroNum: 30, // F × 30 ≥ T × 4 ⇔ F ≥ 0.8 × (T/6) (burden ≥ 80%)
      zeroDen: 4,
      between: (value, windowIncome) =>
        // 15 × (0.8 − burden) ÷ 0.3 with burden = 6 × value ÷ income.
        40 - (300 * value) / windowIncome,
    },
    (burden, points) =>
      points === maxPoints
        ? `Fixed costs are ${percent(burden)} of your average monthly income — ${percent(fullShare)} or less earns the full ${maxPoints} points.`
        : points === 0
          ? `Fixed costs are ${percent(burden)} of your average monthly income — ${percent(zeroShare)} or more earns none of the ${maxPoints} points.`
          : `Fixed costs are ${percent(burden)} of your average monthly income — points are linear between ${percent(fullShare)} (the full ${maxPoints}) and ${percent(zeroShare)} (zero).`,
    inputs,
  )
}

/* --------------------------------------------------------------------- *
 * 4. Subscription load (10) — the BACKLOG #39 replacement
 * --------------------------------------------------------------------- */
function subscriptionLoadComponent(input: HealthScoreInput): ComponentDraft {
  const component = HEALTH_SCORE.components.subscriptionLoad
  const maxPoints = component.maxPoints
  const facts = windowFacts(input)
  const gate = incomeGate(facts)
  const cost = sumMinor(
    ...input.rules.map((rule) =>
      monthlyEquivalentMinor(rule.amountMinor, rule.frequency),
    ),
  )
  const share =
    facts.incomeTotal > 0
      ? (HEALTH_SCORE.windowMonths * cost) / facts.incomeTotal
      : 0
  const inputs: HealthInputRow[] = [
    ...(gate?.inputs ?? []),
    { label: 'Active subscriptions', value: String(input.rules.length) },
    { label: 'Monthly-equivalent cost', value: formatMoney(cost, INR) },
    {
      label: 'Share of average income',
      value: facts.incomeTotal > 0 ? percent(share) : '—',
    },
  ]
  if (gate) {
    return {
      id: component.id,
      points: maxPoints / 2,
      neutral: true,
      reason: gate.reason,
      inputs,
    }
  }
  const rules = input.rules.length
  const rulesText = `${rules} active subscription rule${rules === 1 ? '' : 's'}`
  const costText = `cost about ${formatMoney(cost, INR)} per month`
  const fullShare = component.fullBps / HEALTH_SCORE.bpsPerUnit // 10%
  const zeroShare = component.zeroBps / HEALTH_SCORE.bpsPerUnit // 25%
  return burdenComponent(
    component.id,
    cost,
    facts,
    {
      maxPoints,
      fullNum: 60, // C × 60 ≤ T ⇔ C ≤ (T/6) / 10 (load ≤ 10%)
      fullDen: 1,
      zeroNum: 24, // C × 24 ≥ T ⇔ C ≥ (T/6) / 4 (load ≥ 25%)
      zeroDen: 1,
      between: (value, windowIncome) =>
        // 10 × (0.25 − load) ÷ 0.15 with load = 6 × value ÷ income.
        (50 * (windowIncome - 24 * value)) / (3 * windowIncome),
    },
    (burden, points) =>
      points === maxPoints
        ? `${rulesText} ${costText}, ${percent(burden)} of your average monthly income — ${percent(fullShare)} or less earns the full ${maxPoints} points.`
        : points === 0
          ? `${rulesText} ${costText}, ${percent(burden)} of your average monthly income — ${percent(zeroShare)} or more earns none of the ${maxPoints} points.`
          : `${rulesText} ${costText}, ${percent(burden)} of your average monthly income — points are linear between ${percent(fullShare)} (the full ${maxPoints}) and ${percent(zeroShare)} (zero).`,
    inputs,
  )
}

/* --------------------------------------------------------------------- *
 * 5. Net-worth momentum (15)
 * --------------------------------------------------------------------- */
function netWorthMomentumComponent(input: HealthScoreInput): ComponentDraft {
  const component = HEALTH_SCORE.components.netWorthMomentum
  const maxPoints = component.maxPoints
  const inputs: HealthInputRow[] = [
    { label: 'Net worth 6 months ago (—)', value: '—' },
    { label: 'Net worth now', value: '—' },
    { label: 'Change over six months', value: '—' },
  ]
  const neutral = (reason: string): ComponentDraft => ({
    id: component.id,
    points: maxPoints / 2,
    neutral: true,
    reason,
    inputs,
  })

  // Defensive sort: the assembler supplies ascending months, but the
  // scorer stays correct (and deterministic) regardless of arrival order.
  const series = [...input.netWorth].sort((a, b) =>
    a.month < b.month ? -1 : a.month > b.month ? 1 : 0,
  )
  if (series.length < 2) {
    return neutral(
      'Needs at least two months of net-worth history — save balances in two different months to measure momentum.',
    )
  }
  const latest = series[series.length - 1]
  if (!latest) {
    return neutral(
      'Needs at least two months of net-worth history — save balances in two different months to measure momentum.',
    )
  }
  const baselineTarget = shiftMonth(
    latest.month,
    -HEALTH_SCORE.netWorthLookbackMonths,
  )
  // The LATEST point at least six months before the latest month.
  let baseline: HealthScoreInput['netWorth'][number] | undefined = series[0]
  for (const point of series) {
    if (point.month <= baselineTarget) baseline = point
  }
  // Unreachable (series.length ≥ 2 above); keeps the indexed access honest.
  if (!baseline) return neutral('Needs net-worth history to measure momentum.')
  inputs[0] = {
    label: `Net worth 6 months ago (${baseline.month})`,
    value: formatMoney(baseline.netMinor, INR),
  }
  inputs[1] = {
    label: 'Net worth now',
    value: formatMoney(latest.netMinor, INR),
  }

  const spanMonths =
    (Number(latest.month.slice(0, 4)) - Number(baseline.month.slice(0, 4))) *
      12 +
    (Number(latest.month.slice(5, 7)) - Number(baseline.month.slice(5, 7)))
  if (baseline.month > baselineTarget) {
    const missing = HEALTH_SCORE.netWorthLookbackMonths - spanMonths
    const plural = missing === 1 ? 'month' : 'months'
    return neutral(
      `Needs ${missing} more ${plural} of net-worth history — momentum compares today with six months ago, and your earliest point is only ${spanMonths} ${spanMonths === 1 ? 'month' : 'months'} back.`,
    )
  }
  if (baseline.netMinor === 0) {
    return neutral(
      'Needs a non-zero net worth six months ago — a percentage change from a zero baseline is meaningless.',
    )
  }

  const change = latest.netMinor - baseline.netMinor
  const absBaseline = Math.abs(baseline.netMinor)
  inputs[2] = {
    label: 'Change over six months',
    value: signedPercent(change / absBaseline),
  }
  // Exact legs against |B| (sign-safe): ≥ +5% ⇔ change ≥ ceil(|B|/20);
  // ≤ −5% ⇔ change ≤ −floor(|B|/20).
  if (change >= ceilDiv(absBaseline, 20)) {
    return {
      id: component.id,
      points: maxPoints,
      neutral: false,
      reason: `Net worth moved ${signedPercent(change / absBaseline)} over the six months from ${baseline.month} to ${latest.month} — +5% or better earns the full ${maxPoints} points.`,
      inputs,
    }
  }
  if (change <= -Math.floor(absBaseline / 20)) {
    return {
      id: component.id,
      points: 0,
      neutral: false,
      reason: `Net worth moved ${signedPercent(change / absBaseline)} over the six months from ${baseline.month} to ${latest.month} — −5% or worse earns none of the ${maxPoints} points.`,
      inputs,
    }
  }
  // Linear between: 15 × (change + 5%) ÷ 10%.
  return {
    id: component.id,
    points: maxPoints / 2 + (150 * change) / absBaseline,
    neutral: false,
    reason: `Net worth moved ${signedPercent(change / absBaseline)} over the six months from ${baseline.month} to ${latest.month} — points are linear between −5% (zero) and +5% (the full ${maxPoints}).`,
    inputs,
  }
}

/* --------------------------------------------------------------------- *
 * The scorer
 * --------------------------------------------------------------------- */

/**
 * Scores one assembled input. The input is validated against the feature
 * schema here — this function is the boundary between the SQL assembler
 * and the pure formula. Deterministic: the same input always yields a
 * deep-equal DTO (unit-tested).
 */
export function computeHealthScore(input: HealthScoreInput): HealthScoreDto {
  const model = healthScoreInputDto.parse(input)
  const components = [
    savingsRateComponent(model),
    budgetDisciplineComponent(model),
    fixedCostBurdenComponent(model),
    subscriptionLoadComponent(model),
    netWorthMomentumComponent(model),
  ].map(finalize)
  return {
    month: model.month,
    total: components.reduce((sum, component) => sum + component.points, 0),
    components,
  }
}
