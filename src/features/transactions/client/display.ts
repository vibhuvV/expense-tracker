import type { TransactionDto } from '../schema'

/**
 * How one transaction is DESCRIBED across the list, the Trash, the detail
 * dialog and the calendar's day sheet (ADR-0018). Pure word and sign work
 * over the DTO — no formatting, no arithmetic beyond a sign flip; every
 * amount still goes through formatMoney where it is rendered.
 */

/** The fields every helper below reads. */
export type PaymentView = Pick<
  TransactionDto,
  'kind' | 'amountMinor' | 'isRefund' | 'paymentMethod' | 'cardId' | 'cardName'
>

/** A repayment moves money from Cash & Bank to a card: not income, not spending. */
export function isRepayment(
  transaction: Pick<TransactionDto, 'kind'>,
): boolean {
  return transaction.kind === 'transfer'
}

/** Money that comes IN: income, and a card refund (money returned to the card). */
export function isMoneyIn(
  transaction: Pick<TransactionDto, 'kind' | 'isRefund'>,
): boolean {
  return transaction.kind === 'income' || transaction.isRefund === true
}

/**
 * A row's contribution to a day's net: income and refunds add, spending
 * subtracts, and a repayment counts for nothing — it only moves money
 * between the user's own Cash & Bank and a card, so counting it would
 * inflate the day's totals.
 */
export function signedMinor(
  transaction: Pick<TransactionDto, 'kind' | 'amountMinor' | 'isRefund'>,
): number {
  if (isRepayment(transaction)) return 0
  return isMoneyIn(transaction)
    ? transaction.amountMinor
    : -transaction.amountMinor
}

/** What a row is called in lists: its category, or "Card repayment" for a transfer. */
export function transactionTitle(
  transaction: Pick<TransactionDto, 'kind' | 'category'>,
): string {
  if (isRepayment(transaction)) return 'Card repayment'
  return transaction.category?.name ?? 'Uncategorised'
}

/** The row's type in words — for badges and accessible names. */
export function typeLabel(
  transaction: Pick<TransactionDto, 'kind' | 'isRefund'>,
): string {
  if (isRepayment(transaction)) return 'Card repayment'
  if (transaction.isRefund === true) return 'Refund'
  return transaction.kind === 'income' ? 'Income' : 'Expense'
}

/**
 * Where the money moved, in words.
 *
 * - Income and Cash & Bank purchases: "Cash & Bank".
 * - A card purchase: the card's current name (archived cards keep theirs).
 * - A refund: "Refund to <card>".
 * - A repayment: "Cash & Bank → <card>" (the source is always Cash & Bank).
 * - A legacy expense with no recorded method: "Payment method unknown".
 */
export function paymentLabel(transaction: PaymentView): string {
  if (transaction.kind === 'income') return 'Cash & Bank'
  const hasCard = (transaction.cardId ?? null) !== null
  const card = transaction.cardName ?? 'card'
  if (isRepayment(transaction)) return `Cash & Bank → ${card}`
  if ((transaction.paymentMethod ?? null) === 'card' && hasCard) {
    return transaction.isRefund === true ? `Refund to ${card}` : card
  }
  if ((transaction.paymentMethod ?? null) === 'cash_bank') return 'Cash & Bank'
  return 'Payment method unknown'
}
