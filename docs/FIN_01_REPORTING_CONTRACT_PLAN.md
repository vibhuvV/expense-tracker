# FIN-01 · Reporting semantics and reconciliation tests

P0 item from the [product roadmap](NEW_FEATURES_PRD.md). Plan index: [P0 implementation plans](P0_IMPLEMENTATION_PLANS.md).
**Status: done** — implemented on `phase/12-trust` and merged to `main` on 21 December 2026, tasks
1.1–1.9 inclusive; the contract suite is green and the security review of the MCP change found no
high- or medium-severity issues (its one low note — a missing boundary output parse on
`getMcpTransactions` — was fixed in the same merge).

**Goal.** Make the reporting contract impossible to break silently. One set of labelled figures — income,
consumption, investment contributions, income after spending and investments, recorded Cash & Bank
movement — is defined once in `src/db/reporting.ts` and proven equal across the dashboard, budgets,
calendar, CSV, the paginated list and MCP on one fixture.
**Branch.** `phase/12-trust`, first half. **Size.** S–M, 2–4 days, almost all of it tests.
**Schema change.** None.

## What exists today

Phase 10 (investment reporting) and the credit card work already delivered most of this item:

- `src/db/reporting.ts` is the single definition of how a row contributes to spending, cash flow and
  card debt: `isContribution`, `isSpending`, `signedExpenseMinor`, `spendingMinor`, `cashFlowMinor`,
  `debtMinor`. An audit for this plan found every SQL money aggregate in `src/features` going through
  these expressions. The only raw `amount_minor` sums are income rows, which are always positive, and
  the z-score statistics.
- Every transaction DTO carries `reportingClassification` (`spending`, `investment`, `income`,
  `transfer`), stored per row after the per-user investment review.
- `dashboardMonth` (`src/features/insights/server/queries.ts`) returns income, consumption, savings,
  savings rate, contributions, recorded Cash & Bank flow with an unknown-method count, and a
  completeness flag that MCP exposes as `cashFlow[].complete`.
- Card purchases, repayments and refunds are tested against the dashboard, budgets, cash flow and card
  debt (`tests/server/insights.server.test.ts`, `tests/server/payment-card-service.server.test.ts`).
- MCP writes are exactly-once and tested for retries, concurrent retries, cross-midnight replays and
  bulk rollback (`tests/server/mcp.service.test.ts`).

Two things are missing: the residual figure the roadmap asks to be labelled, and one fixture that
holds every surface to the same numbers.

## Scope

**In:** the reporting contract written down in one place · the "income after spending and investments"
figure on the dashboard and in MCP · a signed amount on MCP rows · a fixture-based contract suite ·
an idempotency inventory.
**Out:** loans and principal/interest splits (DEBT-01), investment sales, account opening balances
(CASH-01), goal funding (GOAL-01), optimistic concurrency for browser edits, and the 30-day upcoming
list's missing ledger dedupe, which [PAY-01](PAY_01_UPCOMING_OBLIGATIONS_PLAN.md) slice a fixes together
with the journey that depends on it.

## 1. Write the contract down (ARCH, DOCS)

Architecture §8 gains one section, "Reporting contract", replacing the two partial tables in the
[credit card](CREDIT_CARD_IMPLEMENTATION_PLAN.md) and [investment](INVESTMENT_IMPLEMENTATION_PLAN.md)
plans. Per currency, per calendar month in the user's time zone, live rows only:

| Recorded row | Income | Consumption | Contributions | Cash & Bank flow | Card debt |
| --- | ---: | ---: | ---: | ---: | ---: |
| Income | + | 0 | 0 | + | 0 |
| Cash & Bank expense | 0 | + | 0 | − | 0 |
| Card expense (purchase, fee, interest) | 0 | + | 0 | 0 | + |
| Contribution in an investment category, after opt-in | 0 | 0 | + | − from Cash & Bank, 0 on a card | + on a card |
| Card refund | 0 | − | − for a refunded contribution | 0 | − |
| Repayment (transfer) | 0 | 0 | 0 | − | − |
| Expense with an unknown payment method | 0 | + | + for a contribution | 0, and the total is marked incomplete | 0 |
| Goal entry | 0 | 0 | 0 | 0 | 0 |

The figures derived from it:

| Figure | Wire name | Definition |
| --- | --- | --- |
| Income | `kpis.income` | Sum of income rows. |
| Consumption | `kpis.expenses` | Sum of spending rows; a refund is negative in the month received. |
| Investment contributions | `investments` | Sum of contribution rows. Before opt-in it is an estimate from current category flags and the rows stay in consumption. |
| Net savings | `kpis.savings` | Income − consumption. Includes contributions after opt-in. |
| Income after spending and investments | `afterSpendingAndInvestments` (new) | Savings − contributions. Defined only after opt-in. Before goals, upcoming bills and opening balances; never a balance. |
| Savings rate | `kpis.savingsRate` | Savings ÷ income; null when income is zero. |
| Recorded Cash & Bank flow | `cashFlow` | Income − Cash & Bank expenses − Cash & Bank contributions − repayments. |
| Card outstanding | `outstandingMinor` | Opening amount + card activity from the opening date through the chosen day. Includes unbilled activity; never an amount due. |

**Completeness.** A period is complete for cash flow when no expense has an unknown payment method
(`cashFlow[].unknownExpenseCount`). Nothing is synced, so "last sync" does not apply. Money is never
invented to close a gap: an unknown method counts as spending and contributes nothing to cash flow.

Glossary additions: **consumption**, **contribution** (exist), plus **income after spending and
investments**, **recorded Cash & Bank flow**, **card outstanding**, **complete**.

## 2. Add the missing figure (BE, FE)

- `buildDashboardMonth` (`src/features/insights/server/assemble.ts`) returns
  `afterSpendingAndInvestments: CurrencyTotal[]`, computed per currency as savings minus contributions
  with `sumMinor`. `dashboardMonthDto` declares it optional: it is present exactly when
  `investmentReporting` is true, because before opt-in contributions sit inside consumption and
  subtracting them again would double-count.
- `KpiCards` (`src/features/insights/components/kpi-cards.tsx`) shows one line under the savings
  amount, after opt-in only: "After spending and investments ₹1,20,555.95", with the helper "Income
  left after consumption and this month's contributions — before goals and upcoming bills. Not your
  account balance."
- MCP: `dashboardSummaryDto` gains `incomeAfterSpendingAndInvestments` (an empty array before opt-in)
  and the text summary gains one line. The tool description lists it with its definition.

## 3. Signed amounts on MCP rows (BE)

`mcpTransactionEntryDto` gains `signedAmountMinor`: negative for a card refund, otherwise the stored
amount. `amountMinor` and `isRefund` stay as they are. Additive; older callers are unaffected. This is
what lets a client reconcile a paginated list against the dashboard without knowing the refund rule.

## 4. The fixture and the contract suite (TE)

`tests/helpers/reporting-fixture.ts` builds one December through the real services (cards, transactions,
rules, budgets, goals). It reproduces the roadmap's snapshot, which is internally consistent: all card
purchases since the opening dates, no refunds, and the opening debt repaid during the month. Amounts
come from the roadmap; every id is created per run, never hardcoded.

| Group | Rows | Amount |
| --- | --- | ---: |
| Income | Salary 2,40,000.00 and interest 7,639.00 | 2,47,639.00 |
| Cash & Bank consumption | Pocket Money 10,000.00 · Transport 634.00 · Subscriptions 299.00 · Groceries 494.56 | 11,427.56 |
| Card consumption | Groceries 11,517.95 · Food & Dining 7,925.51 · Travel 5,991.82 · Shopping 1,221.00 · Education 3,455.63 · Entertainment 1,143.58 · Health 10,900.00 | 42,155.49 |
| Contributions from Cash & Bank | Four SIPs: 25,000 · 20,000 · 20,000 · 8,500 | 73,500.00 |
| Repayments to the cards | Three transfers | 39,887.68 |
| Card opening amounts | Three cards | 39,887.68 |
| Budget limits | Groceries 20,000 · Pocket Money 10,000 · Food & Dining 8,000 · Transport 7,000 · Travel 5,000 · Shopping 5,000 · Education 4,000 · Entertainment 2,000 · Subscriptions 1,000 | 62,000.00 |

The suite `tests/server/reporting-contract.server.test.ts` runs scenarios through the services and
asserts every surface for each. "Every surface" means `dashboardMonth`, `budgetProgressForMonth`,
`calendarMonth`, `exportTransactionsCsv`, the paginated `listTransactions`, `getMcpTransactions` and
`getMcpDashboardSummary`.

| # | Scenario | Asserts |
| --- | --- | --- |
| S1 | The fixture | Income 2,47,639.00 · consumption 53,583.05 · contributions 73,500.00 · savings 1,94,055.95 · after spending and investments 1,20,555.95 · savings rate 78.36 % · Cash & Bank flow 1,22,823.76, complete · card outstanding 42,155.49. Budgeted consumption 42,683.05 and Health unbudgeted at 10,900.00. |
| S2 | ₹1,000 card purchase, then a ₹1,000 repayment | Consumption 1,000 · one transfer · outstanding 0 · Cash & Bank flow −1,000. |
| S3 | ₹200 refund on that purchase, same month | Consumption 800 and card debt reduced by 200. In a later month: that month's consumption is −200, shown as an adjustment, and the original month is unchanged. |
| S4 | Goal entries | Adding funds, withdrawing and editing a goal change no figure on any surface and create no transaction row. |
| S5 | Contribution from a rule | The SIP posts once; a second materialiser run and a concurrent one add nothing. |
| S6 | Pagination parity | With more rows than two UI pages and four MCP pages, the paginated lists, the CSV rows, the budgets' spend and the calendar totals each sum to the dashboard figures. |
| S7 | Incomplete data | An expense with an unknown payment method: consumption includes it, Cash & Bank flow is flagged incomplete with a count of 1 on the dashboard and in MCP. |
| S8 | Reporting off | Contributions count as consumption, `afterSpendingAndInvestments` is absent, and the MCP text says separate reporting is off. |
| S9 | Two users | User B's rows move none of user A's figures. |
| S10 | Trash and restore | A soft-deleted row leaves every surface; restoring it returns. |

Also required: a unit test for the new assembly field, a client test that the KPI line renders with the
fixture numbers and is absent before opt-in, and one end-to-end step in `tests/e2e/dashboard.spec.ts`
(card purchase, repayment, refund each appear once).

## 5. Idempotency inventory (TE)

Record the protection on every mutating operation and add a test where the table has a gap. What
exists today:

| Operation | Protection | Tested in |
| --- | --- | --- |
| MCP add and bulk add | Request-id ledger, claim and write in one transaction; a failed bulk rolls back | `tests/server/mcp.service.test.ts` |
| Recurring materialiser | Unique `(rule_id, due_date)`, ledger row inserted first | `tests/server/recurring.server.test.ts` |
| MCP payment edits | `expectedUpdatedAt`; a stale row rolls back the batch | `tests/server/mcp.service.test.ts` |
| Payment repair apply and undo | Request id and review digest | `tests/server/mcp.service.test.ts`, `tests/server/payment-repair.server.test.ts` |
| Card settings | `expectedRevision` | `tests/server/payment-card-service.server.test.ts` |
| Rules, budgets, goals, net worth | Per-user advisory lock inside the write transaction | Each feature's server suite |
| Browser transaction edits | None: the later save wins | Accepted for a single owner; revisit with shared accounts |

## Tasks

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 1.1 | Reporting contract in Architecture §8; glossary terms | ARCH, DOCS | first |
| 1.2 | `afterSpendingAndInvestments` in `buildDashboardMonth` and the DTO, with unit tests | BE | with 1.1 |
| 1.3 | KPI line and helper copy; MCP field, text line and description | FE, BE | after 1.2 |
| 1.4 | `signedAmountMinor` on MCP rows and its schema test | BE | after 1.2 |
| 1.5 | `tests/helpers/reporting-fixture.ts` and the contract suite S1–S10 | TE | after 1.2, 1.4 |
| 1.6 | Idempotency inventory; tests for any gap it finds | TE | with 1.5 |
| 1.7 | Client test and the end-to-end step | FE | after 1.3 |
| 1.8 | PRD: AC7.2 names the new figure, AC7.7 requires the contract suite; MCP plan lists the new fields | DOCS | last |
| 1.9 | Code review; security review of the MCP change | CR, SEC | last |

## Acceptance criteria

- The December fixture reproduces ₹2,47,639 income, ₹53,583.05 consumption, ₹73,500 contributions,
  ₹39,887.68 of repayments and ₹1,20,555.95 after spending and investments, on the dashboard and in MCP.
- ₹1,000 on a card and a ₹1,000 repayment give ₹1,000 consumption, one transfer and no residual debt.
- A ₹200 refund lowers consumption to ₹800 and adjusts card debt; a refund in a later period appears
  there as an explicit adjustment.
- Goal entries, repayments and contributions never create income or duplicate consumption.
- The dashboard and the paginated lists agree; incomplete data stays marked incomplete.

## Verify manually

- Dashboard for a month with a card purchase, a repayment and a refund: the amounts appear once, in the
  expected figures, and the new line reads as the roadmap's residual.
- Ask the connector for the dashboard summary and for all pages of the month's transactions; the sums
  match the page.

## Risks

- The new figure can be misread as free cash. The helper text says what it leaves out.
- The fixture encodes real December totals. They are history and already in the roadmap document;
  only amounts are used, never ids or notes.

## Rollback

Revert the commit. No migration, no stored data, no MCP tool removed; the added fields are optional.
