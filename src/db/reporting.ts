/**
 * Shared signed reporting expressions (ADR-0018) — the ONE definition of how
 * a transaction row contributes to SPENDING, to CASH FLOW and to CARD DEBT.
 * It lives in src/db because repositories (transactions, budgets, recurring,
 * payment-cards) may import only src/db and drizzle-orm (Architecture §3);
 * read models compose these the same way, so no reader invents its own sign
 * rule. This file imports nothing but drizzle-orm and the schema.
 *
 * Both expressions yield paise as stored (always positive amounts, signed
 * here), per row. Callers aggregate in SQL (`sum(…)::bigint`) and group per
 * currency; nothing here sums across currencies (ADR-0005).
 */
import { sql } from 'drizzle-orm'

import { transactions } from './schema'

/**
 * Spending contribution of one row. Storage is always positive: a card
 * refund reverses spending on its RECEIPT date (it keeps its original
 * category), income and repayments are never spending. A legacy expense with
 * an unknown payment method still counts as spending.
 */
export const spendingMinor = sql<number>`case
  when ${transactions.kind} <> 'expense' then 0
  when ${transactions.isRefund} then -${transactions.amountMinor}
  else ${transactions.amountMinor} end`

/**
 * Signed Cash & Bank movement of one recorded row. Income adds cash; a
 * repayment leaves Cash & Bank for the card; a Cash & Bank purchase (or a
 * cash refund) moves cash by its signed spending. Card purchases and refunds
 * move no recorded cash, and an expense with an UNKNOWN payment method
 * contributes nothing until it is assigned — the dashboard reports how many
 * such rows exist so the total can be marked incomplete.
 */
export const cashFlowMinor = sql<number>`case
  when ${transactions.kind} = 'income' then ${transactions.amountMinor}
  when ${transactions.kind} = 'transfer' then -${transactions.amountMinor}
  when ${transactions.paymentMethod} = 'cash_bank' then -(${spendingMinor})
  else 0 end`

/**
 * Signed contribution of one row to a CARD's debt (ADR-0018): a repayment
 * reduces it, a purchase increases it and a card refund reduces it again on
 * its receipt date. Income and Cash & Bank rows never name a card, so their
 * value here is never summed (0). The card read model adds this over the
 * active rows that name the card, from its opening date onward.
 */
export const debtMinor = sql<number>`case
  when ${transactions.kind} = 'transfer' then -${transactions.amountMinor}
  else ${spendingMinor} end`
