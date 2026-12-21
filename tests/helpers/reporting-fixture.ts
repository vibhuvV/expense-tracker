/**
 * The FIN-01 December reporting fixture (Architecture §8): builds one month
 * through the REAL services — categories, cards, transactions, rules,
 * budgets — so the contract suite exercises exactly the paths the app uses.
 * It reproduces the product roadmap's internally consistent December
 * snapshot: all card purchases sit after the opening dates, the opening
 * debt is repaid during the month, and there are no refunds. Amounts are
 * the roadmap's; every id is created per run, never hardcoded.
 */
import { randomUUID } from 'node:crypto'

import { db } from '../../src/db/client'
import { users } from '../../src/db/schema'
import type { Scope } from '../../src/db/owned'
import { createCategory } from '../../src/features/categories/server/service'
import { createTransaction } from '../../src/features/transactions/server/service'
import { createPaymentCard } from '../../src/features/payment-cards/server/service'
import { createRule } from '../../src/features/recurring/server/service'
import { materializeForUser } from '../../src/features/recurring/server/materialize'
import { setBudget } from '../../src/features/budgets/server/service'

/** Mid-December morning IST: budgets are settable for 2026-12 and a rule
 *  anchored on this day posts on the first materialiser run. */
export const FIXTURE_NOW = new Date('2026-12-20T10:30:00.000Z')
export const MONTH = '2026-12'
/** Any day late in the month: past days never project, and no rule is due. */
export const MONTH_END = '2026-12-31'

/** The roadmap's December snapshot, in integer paise (INR throughout). */
export const DECEMBER = {
  incomeMinor: 2_47_63_900,
  consumptionMinor: 53_58_305,
  contributionsMinor: 73_50_000,
  savingsMinor: 1_94_05_595,
  afterSpendingAndInvestmentsMinor: 1_20_55_595,
  cashFlowMinor: 1_22_82_376,
  repaymentsMinor: 39_88_768,
  cardOutstandingMinor: 42_15_549,
  budgetLimitsMinor: 62_00_000,
  budgetedConsumptionMinor: 42_68_305,
  unbudgetedMinor: 10_90_000,
  /** savings ÷ income — the exact division the assembly performs. */
  savingsRate: 1_94_05_595 / 2_47_63_900,
} as const

export interface ReportingFixture {
  scope: Scope
  /** Category id by the fixture's short key. */
  category: Record<string, string>
  /** Card id by the fixture's short key. */
  card: Record<string, string>
  /** The four SIP rule ids (S5). */
  ruleIds: string[]
}

/** A fresh user row (prefs are columns on users); opt-in defaults to ON so
 *  contributions classify per the reviewed contract. */
export async function createReportingUser(
  name: string,
  investmentReporting = true,
): Promise<Scope> {
  const [row] = await db
    .insert(users)
    .values({
      id: randomUUID(),
      name,
      email: `${name}-${randomUUID()}@example.test`,
      emailVerified: true,
      investmentReporting,
      investmentReviewed: investmentReporting,
    })
    .returning({ id: users.id })
  if (!row) throw new Error(`user insert returned no row for ${name}`)
  return { userId: row.id }
}

const CATEGORIES: Array<{
  key: string
  name: string
  kind: 'expense' | 'income'
  isInvestment?: boolean
}> = [
  { key: 'salary', name: 'Salary', kind: 'income' },
  { key: 'interest', name: 'Interest', kind: 'income' },
  { key: 'pocketMoney', name: 'Pocket Money', kind: 'expense' },
  { key: 'transport', name: 'Transport', kind: 'expense' },
  { key: 'subscriptions', name: 'Subscriptions', kind: 'expense' },
  { key: 'groceries', name: 'Groceries', kind: 'expense' },
  { key: 'foodDining', name: 'Food & Dining', kind: 'expense' },
  { key: 'travel', name: 'Travel', kind: 'expense' },
  { key: 'shopping', name: 'Shopping', kind: 'expense' },
  { key: 'education', name: 'Education', kind: 'expense' },
  { key: 'entertainment', name: 'Entertainment', kind: 'expense' },
  { key: 'health', name: 'Health', kind: 'expense' },
  {
    key: 'mutualFunds',
    name: 'Mutual Funds',
    kind: 'expense',
    isInvestment: true,
  },
]

/** Budget limits: 9 budgeted consumption categories, ₹62,000 in total. */
const BUDGET_LIMITS: Array<[string, string]> = [
  ['groceries', '20,000'],
  ['pocketMoney', '10,000'],
  ['foodDining', '8,000'],
  ['transport', '7,000'],
  ['travel', '5,000'],
  ['shopping', '5,000'],
  ['education', '4,000'],
  ['entertainment', '2,000'],
  ['subscriptions', '1,000'],
]

/** Cash & Bank consumption: ₹11,427.56. */
const CASH_EXPENSES: Array<[string, string, string]> = [
  ['pocketMoney', '10,000.00', '02'],
  ['transport', '634.00', '03'],
  ['subscriptions', '299.00', '05'],
  ['groceries', '494.56', '06'],
]

/** Card consumption: ₹42,155.49 spread over the three cards. */
const CARD_EXPENSES: Array<[string, string, string, string]> = [
  ['groceries', '11,517.95', '07', 'alpha'],
  ['foodDining', '7,925.51', '08', 'beta'],
  ['travel', '5,991.82', '09', 'gamma'],
  ['shopping', '1,221.00', '10', 'alpha'],
  ['education', '3,455.63', '11', 'beta'],
  ['entertainment', '1,143.58', '12', 'gamma'],
  ['health', '10,900.00', '13', 'alpha'],
]

/** Three repayments that clear the three openings exactly (₹39,887.68). */
const OPENINGS: Array<[string, string, string, string]> = [
  ['alpha', 'Card Alpha', '1111', '15,000.00'],
  ['beta', 'Card Beta', '2222', '14,887.68'],
  ['gamma', 'Card Gamma', '3333', '10,000.00'],
]

/** Four Cash & Bank SIPs posting through the engine (₹73,500.00). */
const SIPS = [2_500_000, 2_000_000, 2_000_000, 850_000]

/**
 * The full December month for one user: income, Cash & Bank and card
 * consumption, contributions from rules, repayments and budgets. Card
 * purchases, repayments and refunds keep their single month meaning: every
 * recorded row lands inside December.
 */
export async function buildDecemberFixture(
  scope: Scope,
): Promise<ReportingFixture> {
  const category: Record<string, string> = {}
  for (const spec of CATEGORIES) {
    const created = await createCategory(
      scope,
      {
        name: spec.name,
        kind: spec.kind,
        color: '#3b82f6',
        icon: 'tag',
        ...(spec.isInvestment ? { isInvestment: true } : {}),
      },
      FIXTURE_NOW,
    )
    category[spec.key] = created.id
  }

  const card: Record<string, string> = {}
  for (const [key, name, lastFour, openingAmount] of OPENINGS) {
    const created = await createPaymentCard(
      scope,
      { name, lastFour, openingDate: '2026-11-01', openingAmount },
      FIXTURE_NOW,
    )
    card[key] = created.id
  }

  const add = (input: Record<string, unknown>) =>
    createTransaction(scope, input, FIXTURE_NOW)

  // Income: ₹2,47,639.00.
  await add({
    kind: 'income',
    categoryId: category.salary,
    amount: '2,40,000.00',
    date: `${MONTH}-01`,
  })
  await add({
    kind: 'income',
    categoryId: category.interest,
    amount: '7,639.00',
    date: `${MONTH}-15`,
  })

  for (const [key, amount, day] of CASH_EXPENSES) {
    await add({
      kind: 'expense',
      categoryId: category[key],
      amount,
      date: `${MONTH}-${day}`,
    })
  }
  for (const [key, amount, day, cardKey] of CARD_EXPENSES) {
    await add({
      kind: 'expense',
      categoryId: category[key],
      amount,
      date: `${MONTH}-${day}`,
      paymentMethod: 'card',
      cardId: card[cardKey],
    })
  }

  // Repayments leave Cash & Bank for the cards; they never carry a category.
  for (const [cardKey, amount, day] of [
    ['alpha', '15,000.00', '16'],
    ['beta', '14,887.68', '17'],
    ['gamma', '10,000.00', '18'],
  ] as Array<[string, string, string]>) {
    await add({
      kind: 'transfer',
      amount,
      date: `${MONTH}-${day}`,
      // The wire is explicit: a repayment is paid from Cash & Bank.
      paymentMethod: 'cash_bank',
      cardId: card[cardKey],
    })
  }

  // The contributions post through the engine, not by hand: rules anchored
  // on the fixture day, so the first materialiser run posts each once (S5).
  const ruleIds: string[] = []
  for (const [index, amountMinor] of SIPS.entries()) {
    const rule = await createRule(
      scope,
      {
        kind: 'expense',
        title: `SIP ${index + 1}`,
        amountMinor,
        currency: 'INR',
        categoryId: category.mutualFunds,
        frequency: 'monthly',
        startDate: `${MONTH}-20`,
      },
      FIXTURE_NOW,
    )
    ruleIds.push(rule.id)
  }
  const run = await materializeForUser(scope, FIXTURE_NOW)
  if (run.transactionsCreated !== SIPS.length) {
    throw new Error(
      `fixture engine posted ${run.transactionsCreated} of ${SIPS.length} SIPs`,
    )
  }

  for (const [key, amount] of BUDGET_LIMITS) {
    await setBudget(scope, { categoryId: category[key], amount }, FIXTURE_NOW)
  }

  return { scope, category, card, ruleIds }
}

/** A minimal one-category user for the small scenarios (S2–S4, S7, S10). */
export async function createExpenseCategory(
  scope: Scope,
  name = 'Everyday',
): Promise<string> {
  const created = await createCategory(
    scope,
    { name, kind: 'expense', color: '#3b82f6', icon: 'tag' },
    FIXTURE_NOW,
  )
  return created.id
}
