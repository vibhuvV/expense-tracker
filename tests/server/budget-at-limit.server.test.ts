/**
 * FIN-02 — the Release A gate (docs/FIN_02_BUDGET_STATUS_PLAN.md): the
 * roadmap's December, on the same fixture the reporting contract uses,
 * shows Pocket Money ₹10,000 of ₹10,000 as AT LIMIT on every reader — the
 * budgets month view, the insight cards, the health score and the MCP
 * summary — never as over. Travel stays over by ₹991.82 with a critical
 * card, Food & Dining keeps its ₹74.49, Health stays unbudgeted and
 * coverage reads 79.66 %. Two-user isolation closes the suite.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

// vi.mock MUST stay the first statement (ADR-0013 amendment).
vi.mock('../../src/db/client', async () => {
  const helpers = await import('../helpers/db')
  return { pool: helpers.pool, db: helpers.testDb }
})

import type { Scope } from '../../src/db/owned'
import { listForMonth } from '../../src/features/budgets/server/service'
import { updateCategory } from '../../src/features/categories/server/service'
import { monthInsights } from '../../src/features/insights/server/queries'
import { healthScore } from '../../src/features/health-score/server/queries'
import { getMcpDashboardSummary } from '../../src/features/mcp/server/service'
import { setupTestDb, truncateAll } from '../helpers/db'
import {
  buildDecemberFixture,
  createReportingUser,
  DECEMBER,
  FIXTURE_NOW,
  MONTH,
  MONTH_END,
  type ReportingFixture,
} from '../helpers/reporting-fixture'

beforeAll(async () => {
  await setupTestDb()
})
beforeEach(async () => {
  await truncateAll()
})

/** The roadmap's budget table, in integer paise. */
const POCKET_MONEY = 10_00_000
const TRAVEL_LIMIT = 5_00_000
const TRAVEL_OVER = 99_182
const FOOD_LEFT = 7_449
const AT_LIMIT_REASON =
  'Fully used — ₹10,000.00 of ₹10,000.00. Anything more is over.'

/** The fixture's category id for a short key — never undefined. */
function categoryId(fixture: ReportingFixture, key: string): string {
  const id = fixture.category[key]
  if (!id) throw new Error(`fixture has no category "${key}"`)
  return id
}

describe('the December fixture at the limit', () => {
  let scope: Scope
  let fixture: ReportingFixture

  beforeEach(async () => {
    scope = await createReportingUser('fin02-december')
    fixture = await buildDecemberFixture(scope)
  })

  const budgetCards = async (forScope: Scope) =>
    (
      await monthInsights(forScope, { month: MONTH, today: MONTH_END })
    ).cards.filter((card) => card.id.startsWith('budget-warning'))

  const budgetDiscipline = async (forScope: Scope) =>
    (
      await healthScore(forScope, { today: MONTH_END, now: FIXTURE_NOW })
    ).components.find((component) => component.id === 'budget-discipline')

  test('Pocket Money at exactly its limit is at limit on the month view — never over (AC8.2)', async () => {
    const view = await listForMonth(scope, { month: MONTH })
    const row = (name: string) =>
      view.budgets.find((budget) => budget.categoryName === name)

    expect(view.budgets).toHaveLength(9)
    expect(row('Pocket Money')).toMatchObject({
      spentMinor: POCKET_MONEY,
      budgetMinor: POCKET_MONEY,
      remainingMinor: 0,
      status: 'at_limit',
      categoryIsFixed: false,
      reason: AT_LIMIT_REASON,
    })
    // Travel is the month's one real overrun, stated to the paisa.
    expect(row('Travel')).toMatchObject({
      budgetMinor: TRAVEL_LIMIT,
      remainingMinor: -TRAVEL_OVER,
      status: 'over',
      reason: '₹991.82 over the ₹5,000.00 limit.',
    })
    expect(row('Food & Dining')).toMatchObject({
      remainingMinor: FOOD_LEFT,
      status: 'warning',
      reason: '₹74.49 left of ₹8,000.00 — 80 % or more used.',
    })
    expect(row('Groceries')).toMatchObject({
      status: 'ok',
      reason: '₹7,987.49 left of ₹20,000.00.',
    })

    // Every budget carries its reason; only Travel is over and only Pocket
    // Money sits at its limit.
    expect(view.budgets.every((budget) => budget.reason.length > 0)).toBe(true)
    expect(
      view.budgets
        .filter((b) => b.status === 'over')
        .map((b) => b.categoryName),
    ).toEqual(['Travel'])
    expect(
      view.budgets
        .filter((b) => b.status === 'at_limit')
        .map((b) => b.categoryName),
    ).toEqual(['Pocket Money'])
    // Most urgent first: the overrun, then the budget at its limit.
    expect(view.budgets.slice(0, 2).map((b) => b.categoryName)).toEqual([
      'Travel',
      'Pocket Money',
    ])
  })

  test('Health is unbudgeted and coverage reads 79.66 % (AC8.5)', async () => {
    const view = await listForMonth(scope, { month: MONTH })
    expect(view.unbudgeted).toHaveLength(1)
    expect(view.unbudgeted[0]).toMatchObject({
      categoryName: 'Health',
      spentMinor: DECEMBER.unbudgetedMinor,
    })
    expect(view.coverage).toHaveLength(1)
    const coverage = view.coverage[0]
    expect(coverage).toMatchObject({
      currency: 'INR',
      budgetedMinor: DECEMBER.budgetedConsumptionMinor,
      unbudgetedMinor: DECEMBER.unbudgetedMinor,
    })
    // The roadmap's 79.66 %, to two decimals.
    const percent = (coverage?.coveredPercent ?? 0) * 100
    expect(Math.round(percent * 100) / 100).toBe(79.66)
    // The two parts are the consumption the dashboard reports (FIN-01).
    expect(
      (coverage?.budgetedMinor ?? 0) + (coverage?.unbudgetedMinor ?? 0),
    ).toBe(DECEMBER.consumptionMinor)
  })

  test('the cards: critical for Travel, informational for Pocket Money, a warning for Food & Dining (AC8.4)', async () => {
    const cards = await budgetCards(scope)
    const id = (key: string) => `budget-warning:${categoryId(fixture, key)}:INR`

    // The overrun leads, then the warnings by spend, then the at-limit note.
    expect(cards.map((card) => [card.id, card.severity])).toEqual([
      [id('travel'), 'critical'],
      [id('foodDining'), 'warning'],
      [id('education'), 'warning'],
      [id('pocketMoney'), 'info'],
    ])
    expect(cards[0]?.body).toContain('₹991.82 over')
    expect(cards[3]).toMatchObject({
      title: 'Pocket Money budget fully used',
      body: "You've spent ₹10,000.00 of your ₹10,000.00 Pocket Money budget — exactly at the limit, not over it. Anything more is an overrun.",
    })
    // Nothing on the dashboard calls Pocket Money an overrun.
    expect(cards[3]?.severity).toBe('info')
  })

  test('the health score counts Pocket Money on track: full credit at the limit (AC16.4)', async () => {
    const component = await budgetDiscipline(scope)
    // Five budgets ok + Pocket Money at its limit; two warnings; Travel over.
    expect(component?.inputs).toEqual([
      { label: 'Budgets on track', value: '6' },
      { label: 'At limit', value: '1' },
      { label: 'Budgets in warning', value: '2' },
      { label: 'Over budget', value: '1' },
    ])
    expect(component?.reason).toBe(
      '6 of 9 budgets on track, 2 in warning, 1 over budget — each on-track budget earns full credit, a warning half, an over budget none. A budget used exactly to its limit counts as on track.',
    )
    // (2 × 6 on track + 2 warnings) ÷ (2 × 9 budgets) of the 20 points —
    // a third higher than the 13.33 the old rule gave this month.
    expect(component?.points).toBeCloseTo((20 * 14) / 18, 10)
    expect(component?.points).toBeGreaterThan((20 * (2 * 5 + 2)) / 18)
  })

  test('the connector summary carries the same statuses, reasons and coverage', async () => {
    const summary = await getMcpDashboardSummary(
      scope,
      { month: MONTH },
      FIXTURE_NOW,
    )
    const row = (name: string) =>
      summary.budgets.find((budget) => budget.category === name)

    expect(summary.budgets).toHaveLength(9)
    expect(row('Pocket Money')).toEqual({
      category: 'Pocket Money',
      status: 'at_limit',
      currency: 'INR',
      budgetMinor: POCKET_MONEY,
      budgetDisplay: '₹10,000.00',
      spentMinor: POCKET_MONEY,
      spentDisplay: '₹10,000.00',
      remainingMinor: 0,
      remainingDisplay: '₹0.00',
      reason: AT_LIMIT_REASON,
      categoryIsFixed: false,
      // BUD-01: a monthly budget carries the period constants, and its text
      // line is exactly the reason (the connector's monthly wording never
      // changed).
      periodKind: 'monthly',
      baseMinor: POCKET_MONEY,
      baseDisplay: '₹10,000.00',
      carryInMinor: 0,
      carryInDisplay: '₹0.00',
      carryOutMinor: null,
      carryOutDisplay: null,
      annualMonthsElapsed: null,
      monthlyFundingMinor: null,
      monthlyFundingDisplay: null,
      text: AT_LIMIT_REASON,
    })
    expect(row('Travel')).toMatchObject({
      status: 'over',
      remainingDisplay: '-₹991.82',
      reason: '₹991.82 over the ₹5,000.00 limit.',
    })
    expect(
      summary.budgets.filter((b) => b.status === 'over').map((b) => b.category),
    ).toEqual(['Travel'])

    // The UI and the connector read contract return the same numbers.
    const view = await listForMonth(scope, { month: MONTH })
    expect(summary.budgetCoverage).toEqual(view.coverage)
    expect(
      summary.budgets.map((b) => [
        b.category,
        b.status,
        b.reason,
        b.categoryIsFixed,
      ]),
    ).toEqual(
      view.budgets.map((b) => [
        b.categoryName,
        b.status,
        b.reason,
        b.categoryIsFixed,
      ]),
    )
  })

  test('a fixed commitment paid to its limit reads "Paid in full", raises no card and keeps full credit', async () => {
    const before = await budgetDiscipline(scope)
    await updateCategory(
      scope,
      { id: categoryId(fixture, 'pocketMoney'), isFixed: true },
      FIXTURE_NOW,
    )

    const view = await listForMonth(scope, { month: MONTH })
    expect(
      view.budgets.find((budget) => budget.categoryName === 'Pocket Money'),
    ).toMatchObject({
      status: 'at_limit',
      categoryIsFixed: true,
      reason: 'Paid in full — exactly the ₹10,000.00 planned. Not an overrun.',
    })

    // No card for Pocket Money; Travel's overrun is still critical.
    const cards = await budgetCards(scope)
    expect(
      cards.filter((card) =>
        card.id.includes(categoryId(fixture, 'pocketMoney')),
      ),
    ).toEqual([])
    expect(cards.map((card) => card.severity)).toEqual([
      'critical',
      'warning',
      'warning',
    ])

    const summary = await getMcpDashboardSummary(
      scope,
      { month: MONTH },
      FIXTURE_NOW,
    )
    expect(
      summary.budgets.find((budget) => budget.category === 'Pocket Money'),
    ).toMatchObject({
      status: 'at_limit',
      categoryIsFixed: true,
      reason: 'Paid in full — exactly the ₹10,000.00 planned. Not an overrun.',
    })

    // The flag changes the words, never the points.
    expect(await budgetDiscipline(scope)).toEqual(before)
  })

  test("user B's readers never show user A's at-limit budget, reason or coverage", async () => {
    const b = await createReportingUser('fin02-b')

    // B has nothing recorded: every reader is empty — never A's figures.
    expect(await listForMonth(b, { month: MONTH })).toMatchObject({
      budgets: [],
      unbudgeted: [],
      coverage: [],
    })
    expect(await budgetCards(b)).toEqual([])
    expect(
      await getMcpDashboardSummary(b, { month: MONTH }, FIXTURE_NOW),
    ).toMatchObject({ budgets: [], budgetCoverage: [] })
    expect(await budgetDiscipline(b)).toMatchObject({
      neutral: true,
      inputs: [
        { label: 'Budgets on track', value: '0' },
        { label: 'At limit', value: '0' },
        { label: 'Budgets in warning', value: '0' },
        { label: 'Over budget', value: '0' },
      ],
    })

    // B's own December, with Pocket Money a fixed commitment: B's readers
    // show B's flag and wording, and A's stay exactly as they were.
    const fixtureB = await buildDecemberFixture(b)
    await updateCategory(
      b,
      { id: categoryId(fixtureB, 'pocketMoney'), isFixed: true },
      FIXTURE_NOW,
    )
    const pocketMoneyOf = async (forScope: Scope) =>
      (await listForMonth(forScope, { month: MONTH })).budgets.find(
        (budget) => budget.categoryName === 'Pocket Money',
      )
    expect(await pocketMoneyOf(b)).toMatchObject({
      status: 'at_limit',
      categoryIsFixed: true,
      reason: 'Paid in full — exactly the ₹10,000.00 planned. Not an overrun.',
    })
    expect(await pocketMoneyOf(scope)).toMatchObject({
      status: 'at_limit',
      categoryIsFixed: false,
      reason: AT_LIMIT_REASON,
    })
    expect(await budgetCards(b)).toHaveLength(3) // no Pocket Money card
    expect(await budgetCards(scope)).toHaveLength(4) // A still has its info card
  })
})
