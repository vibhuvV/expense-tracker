# P0 implementation plans

Implementation plans for the four P0 items of the [product requirements and roadmap](NEW_FEATURES_PRD.md)
(v1.0, 21 December 2026): **FIN-01**, **FIN-02**, **BUD-01** and **PAY-01**.
Status: **in progress.** The owner agreed to decisions D1–D11 on 21 December 2026.

- ✅ **FIN-01** — implemented on `phase/12-trust`, merged to `main` on 21 December 2026 (contract in
  [Architecture §8](ARCHITECTURE.md), `afterSpendingAndInvestments` + MCP `incomeAfterSpendingAndInvestments`
  + `signedAmountMinor`, suite `tests/server/reporting-contract.server.test.ts`).
- ✅ **FIN-02a** — the at-limit budget state ([plan](FIN_02_BUDGET_STATUS_PLAN.md)), implemented on
  `phase/12-trust` and merged to `main` on 22 December 2026 (suite
  `tests/server/budget-at-limit.server.test.ts`). **Release A is complete.** FIN-02b (configurable
  threshold) stays optional (`phase/15-budget-threshold`).
- ✅ **BUD-01** — rollover and annual budgets ([plan](BUD_01_ROLLOVER_BUDGETS_PLAN.md)), implemented
  on `phase/13-budget-periods` and merged to `main` on 22 December 2026: period kinds (`monthly` /
  `rollover` / `annual`), the derived allowance fold ([ADR-0019](DECISIONS/0019-derived-budget-allowance.md)),
  the closed-month warning, the seeded rollover demo budget, both slices a and b (suites
  `tests/server/budgets-periods.server.test.ts`, `tests/unit/budgets/periods.test.ts`; the new
  rollover step in `tests/e2e/budgets.spec.ts`). **Release B is complete.** One review limitation is
  recorded in the plan's §Risks (the dialog's fresh-switch annual preview cannot show year-to-date
  spend client-side).
- ▶️ **Next: PAY-01** slices a–c (`phase/14-obligations`, Release C) — note it shares the MCP files
  and the dashboard page with the code BUD-01 just changed, so it rebases on this merge.

The roadmap was written from the dashboard, the transaction list and the MCP tools, and says so
("not a source-code or UI audit"). Each plan below was written against the code on `main` at `9032bd5`
and starts from what already exists. Where the roadmap and the code disagree, the plan says so.

## The plans

| Plan | Goal | Size | Schema change | Roadmap release |
| --- | --- | --- | --- | --- |
| [FIN-01 · Reporting contract](FIN_01_REPORTING_CONTRACT_PLAN.md) | Pin the reporting rules with fixtures across every surface; add the one missing figure | S–M, 2–4 days | none | A — Trust |
| [FIN-02 · Budget status](FIN_02_BUDGET_STATUS_PLAN.md) | "At limit" becomes its own state and every reader explains it | S, 2–3 days | none (one column if the warning threshold becomes configurable) | A — Trust |
| [BUD-01 · Rollover and annual budgets](BUD_01_ROLLOVER_BUDGETS_PLAN.md) | Unused allowance carries forward; annual limits; the allowance is derived on read | L, 7–10 days | three columns on `budgets` | B — Irregular expenses |
| [PAY-01 · Upcoming obligations](PAY_01_UPCOMING_OBLIGATIONS_PLAN.md) | Obligations list with states, card statements, skip and link | L–XL, 12–16 days | one new table, two ledger columns | C — Upcoming obligations |

Sizes are solo-developer estimates including tests, review and docs, for someone who already knows this
codebase. The roadmap guessed 9½–27 days for the same work and warned that its estimates excluded
unfamiliar architecture and migrations; the larger numbers here are mostly MCP parity, the demo seed and
the existing tests that encode today's behaviour.

## 1. What the code already does

| Roadmap asks for | Code today | Effect on the plan |
| --- | --- | --- |
| FIN-01: one model with explicit reporting roles | Shipped in Phase 10. `src/db/reporting.ts` defines the spending, contribution, cash-flow and card-debt sign of a row once; every transaction DTO carries `reportingClassification` (`spending`, `investment`, `income`, `transfer`). | No new model. Pin it with fixtures. |
| FIN-01: keep bill payments out of spending | A repayment is a `transfer` row with no category (ADR-0018). It leaves spending and reduces recorded cash flow and card debt. | Already true; covered by the new tests. |
| FIN-01: loan principal versus interest | No loan entity exists. Card fees and interest are ordinary card expenses. | Nothing until DEBT-01 (P1). |
| FIN-01: label "unallocated income before other commitments" | Not computed anywhere. The dashboard shows Savings, Monthly investments and Cash & Bank flow; the residual is implicit. | Add one labelled figure. |
| FIN-01: reconciliation details | There is no sync. "Complete" today means no expense has an unknown payment method. Cards have dated opening amounts; Cash & Bank has no balance by design. | Define "complete" precisely. |
| FIN-02: ₹10,000 of ₹10,000 shows as over | Intended by AC8.2 ("Over ≥ 100 %"). `budgetStatus` returns `over` at exactly 100 %, and that reaches the budgets page (which also prints "Fully spent"), the dashboard strip, a critical insight card ("₹0.00 over"), the health score (zero credit) and MCP. | A wire-contract change in four features, plus MCP, the seed and about ten test files. |
| FIN-02: warning threshold "configurable" | The 80 % threshold is a constant with exact integer arithmetic. No setting exists. | Keep 80 % for the fix; configurability is a separate one-day slice. |
| FIN-02: zero budgets | A budget cannot be zero (database check, `parseAmount`, service check). | The status function stays total. No product change. |
| FIN-02: mark predictable commitments | Categories already carry an `is_fixed` flag (AC2.7), used by the fixed-vs-variable chart and the health score. | Reuse it. No new column. |
| BUD-01: rollover and annual budgets | Budgets are strictly monthly: one row per category per month, positive limit; spent is signed consumption for that month with refunds netted. This is [backlog](BACKLOG.md) #10. | New period columns; allowance derived on read. |
| BUD-01: changes default to the next period | `setBudget` defaults to the current month and refuses past months (AC8.3). | Keep that for amount edits; apply the next-period default to period switches. |
| BUD-01: backdated transactions recompute carries | Nothing is stored to recompute: every total is derived from the ledger when it is read. | Derive the carry the same way. Backdating needs a warning, not invalidation. |
| PAY-01: reuse the recurring rules | Rules post real transactions through an idempotent ledger (ADR-0007, ADR-0008). Upcoming bills are a pure 30-day projection with a month calendar (ADR-0016). The 29th–31st already clamp to the last valid day. | Extend; do not rebuild. |
| PAY-01: not exposed to the connector | Confirmed. MCP has nine tools; none reads rules, upcoming bills or card statements. | One new read-only tool. |
| PAY-01: stable ID and states per occurrence | Future occurrences are never stored, so they have neither. For an active rule an overdue occurrence is practically impossible: the first request of the day posts everything due. | A deterministic key, states derived from the ledger, and storage only for skip and link. |
| PAY-01: one-offs, estimated or unknown amounts | Every rule has a fixed amount and posts automatically on its due date (assumption A4). A one-off is a rule whose start and end coincide, and it still posts automatically. | Needs a confirm-before-posting mode. Deferred to a fourth slice. |
| PAY-01: card statement payments | Cards store optional statement and due days as preferences only (AC18.1). Outstanding includes unbilled activity and "is never presented as the amount due" (AC18.4). No statement records exist, and a repayment can never be a recurring rule (database check). | New `payment_card_statements` table with a derived "remaining due". |
| PAY-01: SIP occurrences linked to recorded contributions | True today only when the contributions were generated by SIP rules. If they were entered by hand while a rule also exists, the rule posts again on the due date. | Manual link and match suggestions. |

## 2. Findings from reading the code

- **The 30-day list ignores the ledger.** `upcomingBills` in `src/features/recurring/server/upcoming.ts` never
  loads posted occurrences, so on the due day a bill shows "Posts today" and counts in `next30DaysTotals`
  although its transaction already exists. `calendarMonth` dedupes (AC6.3); the list does not. The recurring
  end-to-end journey depends on this. No recorded-money total is affected. Fixed in PAY-01 slice a.
- **MCP rows carry positive amounts plus an `isRefund` flag.** A client that sums `amountMinor` over expense
  rows overstates spending whenever a refund exists. FIN-01 adds a signed field.
- **The demo seed builds its "Over" example at exactly 100 %** (`budgetAmount` in `src/db/seed.ts`). After
  FIN-02 that row reads "At limit". The seed gains a real over example.
- **The health score gives an exactly-met budget zero credit.** Covered by FIN-02.
- **Browser edits are last-write-wins.** Only MCP edits send `expectedUpdatedAt`; cards use `expectedRevision`.
  Acceptable for a single owner. Recorded in FIN-01, not changed.

## 3. Order and branches

| Release | Branch | Ships | Gate |
| --- | --- | --- | --- |
| A — Trust | `phase/12-trust` | FIN-01, then FIN-02a | December fixture passes; at-limit shown everywhere |
| B — Irregular expenses | `phase/13-budget-periods` | BUD-01a (rollover), then BUD-01b (annual) | Travel and health scenarios pass; existing budgets unchanged |
| C — Upcoming obligations | `phase/14-obligations` | PAY-01a, 01b, 01c as three merges | A posted occurrence is never also listed as upcoming |
| Optional | `phase/15-budget-threshold` | FIN-02b | Only if the owner wants a configurable warning threshold |

B and C touch different features and can run at the same time. They share only the MCP files and the
dashboard page, so merge one before the other rebases. Each slice lands with its own migration(s) and
never edits an applied one.

## 4. Decisions for the owner

Each has a recommendation. None is expensive to reverse; the last column says what a change of mind
would cost.

| # | Decision | Recommendation | Reversal cost |
| --- | --- | --- | --- |
| D1 | Does an exactly-met budget earn full credit in the health score? | Yes. It is the P0 problem: a paid commitment reads as a failure. | Low: one line in `src/features/health-score/score.ts`. |
| D2 | Configurable warning threshold now? | No. Ship the at-limit fix with 80 %, then decide. | None. |
| D3 | What marks a "fixed commitment"? | The category's existing `is_fixed` flag. | Low: add a per-budget flag later. |
| D4 | Is carried allowance stored or derived? | Derived on read from the ledger. | Low. The fold becomes the backfill and the recompute function; the costly part is the stored design itself, whenever it is adopted. |
| D5 | Which edits default to the next month? | Period switches only. Amount edits keep the current month (AC8.3). | Low: a form default. |
| D6 | What does an annual budget cover? | The calendar year, counting spend from 1 January even when the row starts later. The switch defaults to next January. | Medium once rows exist. |
| D7 | What is `budgetMinor` on the wire? | The allowance the status was computed against; new fields carry the parts. | Low: additive fields. |
| D8 | How much of PAY-01 is P0? | Slices a, b and c. Slice d (confirm-before-posting) waits for PLAN-01. | None. |
| D9 | Which scope reads `list_upcoming_payments`? | `transactions:read`, with card statements only for tokens that also hold `cards:read`. No new scope. | Medium: a new scope means a new consent step. |
| D10 | Do card statements go to Trash? | No. Edit with a revision check; delete with a delete revision. | Medium: Trash integration touches the shared page. |
| D11 | Preview or warning for backdated edits? | A non-blocking warning. A numeric preview can follow. | Low. |

## 5. Documents each plan must change

The [PRD](PRD.md) is amended inside each slice, before the new behaviour is enabled, the way Phase 10
amended A7 and AC7. Nothing below is edited by these plans.

| Plan | PRD | Architecture and decisions | Other |
| --- | --- | --- | --- |
| FIN-01 | AC7.2 (the new figure), AC7.7 (contract tests) | Architecture §8 reporting contract; glossary terms | MCP plan: new fields |
| FIN-02 | AC8.2, AC8.4, AC16 (at-limit credit) | Architecture §8 budget paragraph | Implementation plan Phase 6 acceptance ("at exactly 100 %, Over") marked superseded |
| BUD-01 | A9, AC8.1–AC8.3; new AC8.7–AC8.10 | New ADR-0019 (derived allowance); Architecture §4 and §8 | Backlog #10 retired |
| PAY-01 | F6 rewritten; AC18.1 and AC18.4 (statements); A4 note | ADR-0007 and ADR-0016 amended ("settled" replaces "posted"); ADR-0017 tool list | Backlog #5 partly retired, #34 noted |

## 6. Out of scope for P0

Everything the roadmap rates P1 or later: GOAL-01, CASH-01, PLAN-01, DEBT-01, INS-01, REV-01, and MCP-01
beyond the read parity each plan ships. Inside the P0 items the plans deliberately leave out:

- FIN-01: loan principal and interest, investment sales, account opening balances (DEBT-01, CASH-01).
- FIN-02: a configurable warning threshold (slice b, optional); zero-limit budgets.
- BUD-01: negative carry-forward (a deficit borrowing from next month), a custom year-start month,
  manual allowance adjustments, cash reserves for carried allowance (GOAL-01, PLAN-01).
- PAY-01: confirm-before-posting rules with estimated amounts, grace periods, priorities, reminders,
  MCP writes for skip and link.

## 7. Definition of done

The roadmap's definition, mapped to this repository's checks:

- Requirements and acceptance criteria met, with the roadmap's fixtures as tests (TDD for budgets,
  money, dates and the recurring engine, per the root `AGENTS.md`).
- Unit and PostgreSQL service tests, including a two-user isolation test for every new read and write.
- Migration additive, read before applying, rehearsed on a populated schema
  (`tests/server/migrations.server.test.ts`).
- Empty, error and unknown states designed; the UI and the MCP read contract return the same numbers.
- Concise help text for every new figure and state.
- `pnpm check` green, then `pnpm test`, `pnpm test:e2e` and a code review. Security review where a plan
  adds an MCP tool or touches the recurring ledger.
