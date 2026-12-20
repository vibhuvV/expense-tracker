/**
 * The ADR-0018 payment matrix as ONE pure rule, enforced twice: by the Zod
 * contract (`createPaymentTransactionInput`'s superRefine, so the add form
 * gets field-level errors) and by the service (the shared write core and
 * the edit path, so no caller can bypass it). Because both call this
 * function, the form's messages and the server's validation cannot drift.
 *
 * Client-safe: no zod, no I/O. Amounts are always stored POSITIVE — the
 * kind, the payment method, the card and the refund flag together say which
 * way the money flows, so every rule here is about that combination.
 *
 * The matrix (null = a legacy expense whose method was never assigned, kept
 * unknown until the user assigns one):
 *
 * | kind      | paymentMethod | cardId      | categoryId | isRefund |
 * | --------- | ------------- | ----------- | ---------- | -------- |
 * | income    | cash_bank     | absent      | required   | false    |
 * | expense   | cash_bank     | absent      | required   | false    |
 * | expense   | card          | required    | required   | any      |
 * | transfer  | cash_bank     | required    | absent     | false    |
 * | expense   | null          | absent      | required   | false    |
 */
export type PaymentMethod = 'cash_bank' | 'card'

export type PaymentField =
  'categoryId' | 'paymentMethod' | 'cardId' | 'isRefund'

/** The facts to judge. An absent field reads as "not supplied". */
export interface PaymentFacts {
  kind: 'expense' | 'income' | 'transfer'
  categoryId?: string | null
  /** null = unknown (a legacy expense); never written for new rows. */
  paymentMethod?: PaymentMethod | null
  cardId?: string | null
  isRefund?: boolean
}

export interface PaymentIssue {
  /** The field the problem is reported on. */
  field: PaymentField
  /** User-readable; shown inline under that field. */
  message: string
}

/** Every rule the facts break, in field order; empty when the combination is valid. */
export function paymentIssues(facts: PaymentFacts): PaymentIssue[] {
  const issues: PaymentIssue[] = []
  const add = (field: PaymentField, message: string): void => {
    issues.push({ field, message })
  }
  const method = facts.paymentMethod ?? null
  const cardId = facts.cardId ?? null

  if (facts.kind === 'transfer') {
    // A repayment is one row: cash leaves Cash & Bank for the destination
    // card. It is never spending, so it has no category and no refund flag.
    if (facts.categoryId != null) {
      add('categoryId', 'A card repayment cannot have a category.')
    }
    if (!cardId) add('cardId', 'Choose the card you paid.')
    if (method !== 'cash_bank') {
      add('paymentMethod', 'A card repayment is paid from Cash & Bank.')
    }
    if (facts.isRefund) add('isRefund', 'A card repayment cannot be a refund.')
    return issues
  }

  if (facts.categoryId == null) add('categoryId', 'Choose a category.')
  if (method === 'card') {
    if (facts.kind !== 'expense') {
      add('paymentMethod', 'Income is received into Cash & Bank.')
    } else if (!cardId) {
      add('cardId', 'Choose the card.')
    }
    // A card expense may or may not be a refund: both are valid.
    return issues
  }
  // Cash & Bank, or a legacy expense whose method is still unknown: neither
  // can name a card or carry a refund.
  if (cardId) {
    add('paymentMethod', 'Choose the Card payment method to pay with a card.')
  }
  if (facts.isRefund) {
    add('isRefund', 'Only a card purchase can be marked as a refund.')
  }
  return issues
}
