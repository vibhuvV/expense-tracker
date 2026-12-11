import { formatMoney } from '../lib/money'

/**
 * Display-only compaction for the calendar's day cells (owner redesign):
 * at 375 px a cell is ~44 px wide, so ₹15,000.00 must shrink to ₹15k.
 *
 * Integer-only, like every money step in the app (ADR-0005): the amount
 * travels as integer paise, and each scale divides by a fixed integer with
 * a single rounding step (Math.round on a safe integer) — no floats are
 * ever added, compared or accumulated. Anything below the first scale
 * falls through to the canonical formatMoney() string untouched.
 */
const SCALES = [
  // < ₹1,000 → the full grouped amount fits.
  { limitMinor: 100_000, divisor: 0, unit: '' },
  // ₹1,000 … ₹99,999.99 → thousands, one decimal at most (₹1.2k, ₹15k).
  { limitMinor: 10_000_000, divisor: 10_000, unit: 'k' },
  // ₹1,00,000 … ₹99,99,999.99 → lakhs (₹1.2L).
  { limitMinor: 1_000_000_000, divisor: 1_000_000, unit: 'L' },
  // From ₹1 crore up → crores (₹2Cr).
  { limitMinor: Number.MAX_SAFE_INTEGER, divisor: 100_000_000, unit: 'Cr' },
] as const

type MoneyScale = (typeof SCALES)[number]

/** A compact display string for a non-negative minor-unit amount. */
export function compactMoney(amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    // Totals are always non-negative; defensive fallback keeps cells honest.
    return formatMoney(amountMinor, currency)
  }
  // The final scale's limit is MAX_SAFE_INTEGER, so the scan always lands.
  let scale = SCALES.at(-1) as MoneyScale
  for (const candidate of SCALES) {
    if (amountMinor < candidate.limitMinor) {
      scale = candidate
      break
    }
  }
  if (scale.unit === '') return formatMoney(amountMinor, currency)

  // Rounded tenths of the unit: 1200000 paise → 12 tenths of k → '1.2k'.
  // Math.round keeps the single division exact-enough at every safe range
  // and turns it into an integer before any further arithmetic.
  const tenths = Math.round(amountMinor / scale.divisor)
  const whole = Math.floor(tenths / 10)
  const fraction = tenths % 10
  const symbol = currency === 'INR' ? '₹' : `${currency} `
  return `${symbol}${whole}${fraction === 0 ? '' : `.${fraction}`}${scale.unit}`
}
