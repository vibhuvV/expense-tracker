# VV Expense Tracker — Product requirements & roadmap

**Version:** 1.0 · **Date:** 21 December 2026 · **Status:** Proposed  
**Product:** Personal finance management · **Audience:** Product owner and solo developer  
**Decision requested:** Approve the priority order; select individual backlog items as development time permits.

## 1. Executive summary

Evolve VV Expense Tracker from a reliable record of past transactions into a personal financial planning system. The core user question is not merely “How much did I spend?” but “How much can I safely spend, what must I pay next, and am I on track for my goals?”

The product already supports categorised income and expenses, investment reporting, payment accounts, credit card repayments as transfers, budgets, goals, recurring rules (at least one observed), a dashboard and MCP-based workflows. Preserve those capabilities. The biggest opportunity is to connect them via a trustworthy planning model rather than adding more disconnected dashboards.

**Product priorities:**
1. **Trust:** Accurate numbers, transparent definitions, reliable reconciliation.
2. **Plan:** Budgets that work for both regular and irregular spending.
3. **Anticipate:** Upcoming obligations and available-to-spend cash.
4. **Progress:** Funded goals with actionable contribution plans.
5. **Learn:** Useful reviews, trends and explainable health indicators.

Do not require a bank integration, a new UI framework or a rewrite to ship these improvements.

## 2. Evidence and current state

Snapshot fetched directly from VV Expense Tracker on 21 December 2026 (Asia/Kolkata). All 42 December-to-date transactions were paginated and reconciled with dashboard totals.

| Metric | Current value |
|---|---:|
| Recorded income | ₹2,47,639.00 |
| Consumption spending | ₹53,583.05 |
| Investment contributions | ₹73,500.00 |
| Income less consumption | ₹1,94,055.95 |
| Income less consumption and investments | ₹1,20,555.95 |
| Reported recorded Cash & Bank net flow | ₹1,22,823.76 |
| Credit card repayments (transfers) | ₹39,887.68 |
| Credit card outstanding (all three cards) | ₹42,155.49 |
| Reported savings rate (income less spending / income) | 78.36% |
| Financial health score | 53.33/100 |

Credit card balances are outstanding, not verified statement amounts due. Cash flow is a movement, not an account balance. Neither figure is the amount available to spend. The user's earlier ₹50,000 monthly car repayment plan is not present as a December transaction; current amount and due date need confirmation before inclusion in a forecast.

### Current budgets

| Category | Limit | Spending | Remaining |
|---|---:|---:|---:|
| Groceries | ₹20,000 | ₹12,012.51 | ₹7,987.49 |
| Pocket Money | ₹10,000 | ₹10,000.00 | ₹0 |
| Food & Dining | ₹8,000 | ₹7,925.51 | ₹74.49 |
| Transport | ₹7,000 | ₹634.00 | ₹6,366.00 |
| Travel | ₹5,000 | ₹5,991.82 | -₹991.82 |
| Shopping | ₹5,000 | ₹1,221.00 | ₹3,779.00 |
| Education | ₹4,000 | ₹3,455.63 | ₹544.37 |
| Entertainment | ₹2,000 | ₹1,143.58 | ₹856.42 |
| Subscriptions | ₹1,000 | ₹299.00 | ₹701.00 |
| **Total** | **₹62,000** | **₹42,683.05** | **₹19,316.95** |

Health is the only observed spending category without a budget this month (₹10,900 for father's spectacles). Current budget coverage by spending is 79.66%. Travel is over its monthly limit after a Gurugram trip; Pocket Money is reported as “over” even though it exactly equals its limit. The health score declined after tighter budgets were introduced, despite the change primarily being in how limits were configured.

### Latest goals

| Goal | Target | Saved | Remaining | Progress |
|---|---:|---:|---:|---:|
| Emergency Fund | ₹6,00,000 | ₹5,00,000 | ₹1,00,000 | 83.33% |
| Gold accumulation | ₹2,40,000 | ₹1,00,000 | ₹1,40,000 | 41.67% |

Both goals were previously shown at zero. Their updated saved amounts are recorded goal balances, not independently verified asset holdings or necessarily new income. The available connector does not establish whether goal balances are linked to real accounts or whether their history is auditable.

### Evidence boundaries

This is a product discovery review using actual dashboard data, transaction records, payment accounts, and supported MCP actions—not a source-code or UI audit. Features described as missing mean absent from the available evidence/interface unless explicitly observed. Recurring rules are already evidenced; the roadmap proposes extending/reusing them, not necessarily building a new engine. Confirm existing implementations before starting each epic.

## 3. Users, jobs and success criteria

**Primary persona:** A salaried individual with several credit cards, automated investments, family expenses, accelerated debt repayments, irregular travel/health spending, and multiple savings goals. Initial scope: single user, INR, Asia/Kolkata, calendar months.

**Core jobs**
- When I receive my salary, allocate it to commitments, spending and goals.
- When I book a trip or pay an irregular bill, know whether accumulated allowance covers it.
- Before making a purchase, understand genuinely uncommitted cash.
- Before a due date, identify the next cash requirement without double-counting expenses.
- Every Sunday, understand what changed and what action is needed.
- At month end, reconcile accounts, review plans and track progress.

**Proposed success targets** (instrument first; targets are not measured baseline results):
- No discrepancies between transaction rollups and dashboard totals for reconciled periods.
- 100% of exact daily/weekly/monthly calculation regression tests passing.
- 100% of active scheduled commitments identified or explicitly marked unknown.
- At least 90% of discretionary spending covered by a deliberate budget configuration after one month of adoption.
- Weekly review completed in under five minutes; most important next action understandable without opening multiple screens.
- No double counting of repayments, transfers, goal allocations or investment contributions.

**Non-goals for initial roadmap:** trading/investment recommendations, automated movement of real money, tax optimisation, multi-user household sharing, full bank aggregation, gamification, AI chat before deterministic calculations are correct, rebuilding the frontend.

## 4. Prioritised backlog

Priority definitions: **P0** correctness or major core-user blockage; **P1** meaningful capability unlocked by foundations; **P2** enhancements after core flow works; **P3** later/optional. Sizes are relative solo-developer estimates (XS <1 day, S 1–2 days, M 3–5 days, L 6–10 days, XL split into smaller stories). They are planning hypotheses, exclude unfamiliar architecture/migrations and are not delivery commitments.

| ID | Feature | Priority | Size | Depends on | Why now |
|---|---|---|---|---|---|
| FIN-01 | Reporting semantics & reconciliation tests | P0 | M | — | Financial trust; prevents duplicate expenses |
| FIN-02 | Budget status boundary & explanations | P0 | XS–S | FIN-01 | Visible incorrect status for exact limit |
| BUD-01 | Rollover and annual budgets | P0 | M–L | FIN-01, FIN-02 | Directly solves travel/health problem |
| PAY-01 | Upcoming obligations view & matching | P0 | M–L | FIN-01; reuse rules | Required to forecast real cash needs |
| GOAL-01 | Goal funding ledger & plans | P1 | M | FIN-01 | Distinguish allocations, deposits and existing assets |
| CASH-01 | Opening balances & reconciliation | P1 | M–L | FIN-01 | Necessary for true cash availability |
| PLAN-01 | Salary allocation & available to spend | P1 | L | BUD-01, PAY-01, GOAL-01, CASH-01 | Connect budgets, obligations and goals |
| DEBT-01 | Loan tracking and prepayments | P1 | M–L | FIN-01, PAY-01 | Reflect EMI, principal, interest and extra repayments |
| MCP-01 | Read API/MCP parity & contract tests | P1 | S–M per epic | Each corresponding feature | Weekly review otherwise misses important details |
| INS-01 | Explainable health score redesign | P1 | M | FIN-01, BUD-01, PAY-01 | Remove misleading scores; distinguish missing data |
| REV-01 | Weekly/monthly review & forecast | P1 | M | PLAN-01, MCP-01 | Turns data into action |
| BUD-02 | Budget groups, pace & travel tags | P2 | M | BUD-01 | Cross-category visibility without duplicate counting |
| SUB-01 | Subscription inventory & renewals | P2 | S–M | PAY-01 | Track renewal dates, duplicates, annual costs |
| NW-01 | Asset/liability net worth history | P2 | L | CASH-01, GOAL-01, DEBT-01 | Long-term momentum, avoids counting goals twice |
| IMP-01 | Import/review/reconciliation UX | P2 | M–L | FIN-01 | Faster trustworthy data entry |
| UX-01 | Dashboard personalisation & trend reports | P2 | M | REV-01 | Surface relevant actionable info |
| AUTO-01 | Bank feeds / automatic import / smart categorisation | P3 | XL | IMP-01; security review | Useful only after deterministic workflows work |

**Recommended implementation order:** FIN-01 → FIN-02 → BUD-01 → PAY-01 → GOAL-01 and CASH-01 → DEBT-01 and PLAN-01 → INS-01 → REV-01. Ship the matching read tools (MCP-01) with each feature, rather than waiting for the end. If only a weekend is available, ship FIN-02 and targeted FIN-01 regression tests first; next weekend-sized increment: positive carry-forward for one budget category.

## 5. Detailed requirements

### FIN-01 · P0 — Financial correctness and reporting contract

**Problem:** The current dashboard reports a 78.36% savings rate including investment contributions, while users may interpret that as freely spendable income. Card repayments are already transfers; preserve their semantics.

**Requirements**
- Maintain one authoritative transaction/ledger model, with explicit reporting roles for income, consumption, investment contributions, transfers, debt principal and interest/fees. Reuse the existing classification field where suitable.
- Use integer minor units and explicit sign conventions. Account opening balances are not income; refunds reverse original spending and account movements. Internal transfers move money without changing household net worth.
- Centralise derived figures for the UI and MCP. Document period, timezone, exclusions and data completeness.
- Label “income less consumption,” “investment contributions,” “unallocated income before other commitments,” and “net recorded cash movement” distinctly. If realised investment sales are supported, distinguish returned principal from gains; don't treat sale proceeds automatically as salary or savings.
- Add reconciliation details: last sync, unmatched transactions, unassigned method, opening balances, correction/audit history.
- Keep bill payments out of category spending; loan principal is a liability reduction and interest/fees are spending. Investment and goal flows must not be added twice.
- Validate API idempotency, concurrency and transactional integrity on existing mutating operations.

**Acceptance criteria**
- December fixtures reproduce ₹2,47,639 income, ₹53,583.05 consumption, ₹73,500 investments, ₹39,887.68 transfers, ₹1,20,555.95 residual before other obligations.
- Spending ₹1,000 on a card then paying ₹1,000 produces ₹1,000 consumption, one repayment transfer, and no residual card liability.
- A ₹200 refund on that purchase reduces consumption to ₹800 and adjusts card debt correctly; refunds received in a later period show the adjustment explicitly.
- Goal opening balance updates, internal transfers and fund purchases never create false income or duplicate consumption.
- Dashboard and paginated transaction totals match; incomplete data stays marked incomplete, not silently zero.

### FIN-02 · P0 — Budget status and visibility quick win

**Problem:** ₹10,000 spent of ₹10,000 is shown as over budget. Some risk signals conflate a fully funded commitment with a discretionary overrun.

**Requirements**
- State: not configured, on track, near limit (default 80% to <100%, configurable), at limit (=100%), over (>100%). Compute using integer amounts, not rounded percentages.
- Display remaining rupees, allocation, spend and a reason. For zero budgets: no spending is not an overrun; positive spending is over.
- Mark predictable commitments as paid/remaining in their own context; don't penalise exact payment of a planned obligation.
- Show unbudgeted spending and coverage, along with explicitly excluded categories (investments, transfers, debt principal).

**Acceptance criteria**
- Pocket Money ₹10,000/₹10,000 is “at limit”, not “over”.
- Travel ₹5,991.82/₹5,000 is over by ₹991.82 under the existing monthly rule.
- Health ₹10,900 appears as unbudgeted even though all configured budgets could be under limits.
- Food ₹7,925.51/₹8,000 displays ₹74.49 remaining; no divide-by-zero on zero budget.

### BUD-01 · P0 — Rollover and annual budgets

**User story:** As someone with infrequent trips and medical bills, I want unused allowances to accumulate so a large but planned expense does not look like failure.

**MVP requirements**
- Support three mutually exclusive period types per budget: monthly reset (default), monthly rollover, annual. “Fixed commitment” is a planning/criticality flag, not a competing period calculation.
- Rollover: monthly allocation, effective start period, explicit opening carry-in, optional max carried balance (default uncapped). Never accumulate months before start.
- Show planned base, carry-in, adjustment, effective allowance, actual spending, remaining allowance and carry-out. For MVP, carry only positive remaining allowance; a deficit resets to zero next month but remains visible historically. Optional debt carry-forward is deferred.
- Annual: annual limit, year-start month (January default), year-to-date spending, remaining limit, monthly funding suggestion and annual pace. Do not enforce a monthly cap.
- Use net eligible consumption by category; exclude repayments/investment contributions. Refunds are signed transactions with documented period treatment.
- Budget changes default to taking effect next period. Allow deliberate current-period edits; preserve effective-dated history. Historical backdated transactions recompute downstream carries deterministically, with a preview/warning when closed periods change.
- Distinguish allowance from real-money reserve. The first version does not claim cash was set aside merely because unused allowance carried forward. Actual funding is handled by GOAL-01 / PLAN-01.
- Existing monthly budgets migrate unchanged; users opt into rollover/annual on an explicit start month. No accidental carry from periods before tracking began.

**Illustrative proposed policy for this user (not a change to their data)**

| Category | Allocation | Mode |
|---|---:|---|
| Groceries | ₹20,000/mo | Monthly reset |
| Pocket Money | ₹10,000/mo | Monthly, fixed commitment |
| Food & Dining | ₹8,000/mo | Monthly reset |
| Transport | ₹7,000/mo | Monthly reset |
| Travel | ₹5,000/mo | Rollover; ₹60,000/year equivalent |
| Shopping | ₹5,000/mo | Rollover |
| Education | ₹4,000/mo | Rollover |
| Entertainment | ₹2,000/mo | Monthly reset |
| Subscriptions | ₹1,000/mo | Monthly, fixed commitment |
| Health | ₹5,000/mo | Rollover; not a care restriction |
| Total | ₹67,000/mo | Mixed |

Health warnings should encourage funding/review, never discourage necessary medical spending. Known treatment expenses can be planned as separate obligations. Allocation amounts are starter configuration suggestions; actual limits are user-controlled.

**Acceptance criteria / fixtures**
- Start Jan with ₹0 opening carry, ₹5,000 travel allowance. Jan and Feb spend zero; March effective allowance is ₹15,000, spend ₹12,000, carry-out ₹3,000. April available ₹8,000.
- If first month spend is ₹5,991.82, show ₹991.82 over with no historical carry-in; next month starts with ₹5,000 under MVP policy.
- Annual ₹60,000 travel budget with ₹12,000 March spend leaves ₹48,000 even when monthly funding suggestion is ₹5,000.
- Health with ₹10,000 carried + ₹5,000 current allowance and ₹10,900 spend leaves ₹4,100; show funded allowance status independently of balance if the budget has no cash reserve.
- Backdating a January ₹2,000 purchase reduces March carry-in by ₹2,000; current and historical summaries agree.
- Changing a budget from monthly to rollover never fabricates ₹60,000 of carry from prior months.
- Boundary cases: month/year transition, leap year, archived category, refunds, zero limit, opening balance, cap, rounding and historical edits.

### PAY-01 · P0 — Upcoming payment calendar

**Problem:** A recurring transaction rule already exists, but actionable upcoming payments are not exposed to the reviewed connector. Credit card outstanding alone does not tell the user what must be paid or when.

**Requirements**
- Reuse existing recurring rules and generated transaction logic. Forecast future occurrences separately from posted transactions.
- Support obligation types: salary/income, bills/subscriptions, EMI, SIP, planned one-off, credit card statement payment; amount fixed/estimated/unknown, account, currency, next date, recurrence, end rule, grace notes and priority.
- Show list grouped by overdue, next 7/30 days, later; include calendar optional. Each occurrence has a stable ID and states scheduled, due, partially paid, paid, skipped, overdue, cancelled.
- Match generated actual transactions to occurrences; avoid creating duplicates on retry. Manual links and matching previews for ambiguous payments.
- Cards: support statement amount, statement balance as of date, due date, minimum due (informational), payments applied, available outstanding, unbilled activity; manually enter if no statement integration. Unknown due dates show unknown, not a guessed date.
- Account for day-of-month 29/30/31 using a documented last-valid-day rule; respect user's timezone. Do not silently post estimated expenses.
- Reminder notifications optional later; expose deadline data first.

**Acceptance criteria**
- ₹73,500 of expected SIP occurrences linked to four recorded contributions appear paid, do not also appear as upcoming outflows.
- Statement ₹10,000 due on Jan 5, card outstanding ₹15,000, repayment ₹4,000: remaining statement due ₹6,000, total outstanding ₹11,000 (assuming no other changes); no phantom spending.
- Reprocessing a recurring rule cannot duplicate the same occurrence or posted transaction.
- Manual edits, partial settlement, skip and overdue states persist and appear in future forecasts.
- The December card balances ₹42,155.49 do not become “due this week” unless supported by actual due-date information.

### GOAL-01 · P1 — Goal funding ledger & contribution planning

**Problem:** Goal progress is now visible, but the user needs to know what is genuinely reserved, how to contribute and when a target can be reached.

**Requirements**
- For each goal: amount, target date optional, planned contribution, priority, funding source optional, status, contribution and withdrawal ledger with opening balance entry.
- Distinguish goal allocation (earmarked cash), actual account transfer, external asset snapshot and investment valuation. A ledger entry may link to one underlying transaction; do not create another expense just for allocating savings.
- Separate currency-based target for gold from physical quantity/market value if later supported. MVP treats it as a rupee target, not a guaranteed purchasing quantity.
- Show remaining amount, % complete, contribution history, projected completion based on planned contributions, required monthly contribution for a deadline. No investment return assumptions in MVP.
- Prevent the same funds from being counted toward multiple cash-backed goals. Unverified manual balances display “reported”; reconcile when account-linked.
- Add withdraw, pause, reprioritise and complete; overfunding is allowed with a visible surplus. Completion must not imply funds have been spent.

**Acceptance criteria**
- Emergency ₹5L/₹6L is 83.33%, remaining ₹1L. At ₹20k/mo, five contributions remain.
- Gold ₹1L/₹2.4L is 41.67%, remaining ₹1.4L. At ₹10k/mo, 14 contributions remain; at ₹20k/mo, seven.
- Existing goal balances migrate as opening allocations or reported amounts with explicit provenance; they do not inflate December salary.
- A ₹10,000 contribution from existing bank cash raises goal funding and reduces free cash but does not reduce total bank cash or show as consumption unless cash actually leaves the tracked household.
- A withdrawal reduces goal progress; two goals cannot reserve the same account funds. If an asset-backed goal value changes, show valuation separately.

### CASH-01 · P1 — Actual balances and reconciliation

**Requirements**
- Support cash/bank opening balance as of a date and optional manual reconciliation checkpoints, retaining the current consolidated Cash & Bank model as a default. Add multiple accounts only if necessary for actual reservation workflows.
- Current balance = opening balance + signed posted account movements since opening (+ documented reconciliation adjustments). Card liabilities use their own debt balance convention.
- Preview and audit reconciling adjustments rather than overwriting transaction history.
- Mark missing beginning balances or stale checkpoints; net cash flow cannot be substituted for balance.
- Provide balance date, current calculated balance, actual statement balance, discrepancy and resolution.

**Acceptance criteria**
- Starting cash ₹50,000 + inflow ₹20,000 - ₹10,000 outflow = ₹60,000, which is distinct from net flow ₹10,000.
- No opening balance → actual balance unavailable, but net flow still available.
- A cash-to-cash transfer updates both accounts but not consolidated household cash.
- Credit card repayment reduces cash and card debt by the same amount; account-level and consolidated reports reconcile.

### DEBT-01 · P1 — Loans, EMI and principal reduction

**Requirements**
- Add liability account for loan with principal opening balance, rate, contractual EMI, due dates, optional schedule, prepayments and lender statements.
- Support payment breakdown principal, interest and fee; manual actual values authoritative. Forecast amortisation only if rate/schedule details are known; label estimate and permit rate changes.
- Show outstanding principal, next due, extra principal payments, expected payoff scenario and history. Do not automatically assume planned prepayment is a contractual obligation.
- Link loan payment to upcoming occurrence; split principal and interest under one payment without counting cash twice.

**Acceptance criteria**
- ₹18,554 EMI split into ₹14,000 principal and ₹4,554 interest reduces cash ₹18,554, debt ₹14,000 and spending ₹4,554.
- ₹31,446 extra principal payment reduces debt and cash, no consumption expense.
- Plan ₹50,000 for Jimny only after user confirms schedule and amounts; flag when lender balance and calculation differ.

### PLAN-01 · P1 — Salary allocation, sinking funds and available to spend

**User story:** When money arrives, I want every rupee to have a purpose and a reliable number for spending without compromising obligations.

**Requirements**
- Monthly planning view: reliable income, fixed obligations, budget allocations, savings/investment goals, cash buffer, and unallocated plan amount.
- Support reserve envelopes with ledger of allocations, deallocations and spending links. A rollover budget can optionally link to a reserve rather than implying funding automatically.
- Reserve account cash uniquely. Reuse goal earmarks and payment reservations; do not subtract them a second time in free-cash calculations.
- Show separate measures:
  - **Unallocated planned income** = planned income − mutually exclusive planned uses.
  - **Available cash now** = verified liquid cash − unique active cash reservations. Reservations may include card debt to be paid, goals, sinking funds and upcoming commitments.
  - **Forecast cash balance** = starting balance + actual/forecast cash flows over selected horizon. Commitments already recorded are not projected again.
  - **Category allowance** = remaining configured budget, which is not proof of funding.
- Offer an upcoming-30-days cash forecast with confirmed/estimated totals and explicit missing amounts. Future income may support forecasts, never current available cash.
- On card purchase, consume its budget allowance and move applicable earmarked cash into card-payment reserve rather than subtracting both. On repayment, release reserve as cash leaves. Support partially reserved liabilities and avoid treating unbilled balances as immediately due.
- Support salary-day allocation template and preview of changes; no actual bank transactions without a separately authorised integration (out of scope).
- Warn if allocation exceeds cash or planned income; permit revised draft plans and highlight shortfall rather than silently clipping.

**Illustrative monthly plan** (not applied; assumes earlier ₹50k monthly car repayment is still intended):

| Plan item | Amount |
|---|---:|
| Salary | ₹2,47,639 |
| SIPs | ₹73,500 |
| Loan payment including optional prepayment | ₹50,000 |
| Lifestyle & household allocations including travel/health reserves | ₹67,000 |
| Emergency fund | ₹20,000 |
| Gold goal | ₹10,000 |
| Unallocated buffer | ₹27,139 |

Once emergency goal reaches target, offer to reallocate the contribution rather than automatically spending it. Card repayments settle expenses already charged and should be funded by cash reserved at purchase; reconcile opening debt separately in first-use months.

**Acceptance criteria**
- Verified ₹1L cash with ₹20k goal reserve, ₹10k travel reserve, ₹15k unique card reserve results in ₹55k available cash.
- Spending ₹5k on a credit card from the travel reserve shifts ₹5k travel → card reserve; free cash stays ₹55k. Paying that ₹5k reduces cash and card reserve equally; free cash still ₹55k.
- The ₹67k mixed budget and the ₹50k loan, ₹73.5k SIPs, ₹30k goals sum to ₹2,20,500; ₹27,139 remains in the example plan.
- Unknown starting balance or unresolved obligation amount prevents displaying a misleading precise safe-to-spend figure; list what is unknown and give qualified partial figures.
- Plan, actual and forecast amounts are visibly distinct; changing a future plan never rewrites recorded expenses.

### MCP-01 · P1 — Connector and automation feature parity (continuous)

**Requirements**
- Keep existing transaction/dashboard/payment tools stable where possible. Add versioned typed read operations alongside each newly shipped capability.
- Proposed conceptual reads: `list_budgets` with types and carry; `list_upcoming_payments` with date/status; `list_goals` and contribution history; `get_cash_position` with reserves and completeness; `get_plan_summary`; `list_loans`; historical reports with explicit as-of dates.
- Return structured JSON using currency + amountMinor, dates, stable IDs, page cursors, definitions, revisions, source and completeness flags. Distinguish zero vs unknown vs not applicable.
- Writes can be deferred. If introduced, use existing preview/confirmation, idempotency keys, revision checks and atomic bulk patterns. Read reports never mutate user data.
- Scope all requests to authenticated owner; validate access for IDs; cap pagination; redact sensitive card/account details.
- Contract tests ensure MCP summaries match the UI service calculations.

**Acceptance criteria:** Weekly finance automation fetches all pages, new features and historical periods without silently missing obligations. It can report unknown due dates and unverified balances without inventing data. Invalid, stale and cross-owner mutation requests fail safely.

### INS-01 · P1 — Explainable financial health

**Problem:** Current score 53.33 despite a high reported savings rate. Several components (including savings rate) are neutral; reason and data coverage are unclear.

**Requirements**
- Replace opaque scoring with actionable component cards before refining any score: saving/investment discipline, controllable budget adherence, required-payment coverage, emergency preparedness, net worth trend.
- Define each metric, applicable period, direction, data dependencies and why a rating was assigned. Do not imply investment performance or loan principal is consumption.
- Separate “unknown/insufficient data” from neutral performance. Exclude missing metrics from score denominator with a visible coverage percentage, or suppress total below an explicit coverage threshold.
- Respect rollover/annual budgets, fixed commitments at exact limits, and necessary/irregular health spending. Provide informational alerts for necessary expenditure; do not classify it automatically as a behavioural failure.
- Version scoring rules; compare only compatible historical scores or backfill consistently. Avoid rewarding users simply for raising budgets or omitting categories.
- Do not score net-worth momentum until asset/liability snapshots exist. Historical month summaries must show that month's score, or clearly label current score as current.

**Acceptance criteria:** Exact pocket money payment receives no overspend penalty; a funded rollover trip is within plan; missing net worth produces “not available,” not invented points. Every displayed score has a breakdown and coverage flag.

### REV-01 · P1 — Weekly and monthly financial review

**Requirements**
- Summarise last seven days, current month-to-date and comparable previous windows; flag incomplete histories.
- Show three most actionable insights: spending pace for flexible budgets, next 7/30 day obligations, and goal funding gap. Include actual vs planned vs forecast.
- Support month-close checklist: reconcile cards/cash, review uncategorised spending, settle/open obligations, inspect carried balances, allocate leftover money.
- Export a concise summary for the existing Sunday ChatGPT automation, with consistent definitions and source dates.
- No automatic expense/budget edits from review.

**Acceptance criteria:** December report calls out Food & Dining ₹74.49 remaining, travel ₹991.82 over under monthly policy, actual goal progress, and unknown card due dates. No duplicate count of bill repayments or SIPs. First tracked month displays no prior-month trend rather than misleading zero comparison.

## 6. Later-stage requirements

| Epic | Minimum deliverable / acceptance condition |
|---|---|
| BUD-02 | Shared group limit across categories; mixed-category trip tags (hotel, food, cabs) report trip total without adding a second expense; pace warnings only on suitable reset budgets; no overlapping group double counting. |
| SUB-01 | Inventory recurring subscriptions with monthly equivalent, renewal, cancellation state and billing currency; link actual payments and calendar, no duplicate rule creation. |
| NW-01 | Point-in-time asset/liability snapshots for cash, funds, gold, FD, loans and cards; net worth equals assets − liabilities; earmarked goals are not additional assets; distinguish contribution from market movement. |
| IMP-01 | Preview import from statement/CSV or approved email extraction, detect candidate duplicates by date/amount/account/reference and allow user decisions; no silent fuzzy-match auto-deletion; preserve undo/audit. |
| UX-01 | Dashboard action strip, configurable cards, drill-down on totals, month/category/account filters, mobile responsiveness, accessible status labels and clear empty/loading/error states. |
| AUTO-01 | Optional consent-based bank feeds and categorisation suggestions, revoke access and protect secrets; use review queue and reliable deduplication before automatic posting. |

## 7. Product experience and navigation

Prefer extending existing screens before introducing new tabs. Suggested information architecture:
- **Overview:** available cash (or missing-data indicator), upcoming obligations, budget warnings, goal progress.
- **Transactions / accounts:** ledger, classification, card statements, balances and corrections.
- **Plan:** monthly allocations, budget modes, sinking funds, upcoming payments and goals.
- **Reports:** monthly close, trends, health metrics and net worth (when available).

Detailed budget interaction: choose mode → enter base amount → choose effective month → choose opening allowance explicitly → preview → save. For rollover cards show base allocation, carried allowance and used/remaining; fundraising/reservation displayed separately. Use words/status icons as well as colour. Never make a user reverse-engineer the reason a value changed.

## 8. Implementation guardrails, migration and test strategy

**Candidate model boundaries (not prescribed schema):** transaction with reporting classification; account and opening/reconciliation snapshot; effective-dated budget policy; derived period snapshot; recurring rule and obligation occurrence; goal and funding event; reserve allocation; debt account/payment split. Prefer deriving rollups from ledger events; if cached, invalidate/recompute for backdated changes and test parity. Reuse present tables/services where possible.

**Migration**
1. Snapshot current data, create fixture and run before/after comparison for December; keep existing classifications and card repayments intact.
2. Add budget type field default monthly, effective start dates and no carry for legacy rows. Never infer historical funds from budget limits.
3. Add new reporting fields compatibly; retain legacy responses until clients migrate.
4. Migrate goal balances as explicitly reported opening balances; distinguish from new contributions.
5. Populate optional balance/statement/loan details only after user confirms. Unknown values remain nullable.
6. Release behind feature flags where helpful; no destructive migration without tested rollback.

**Regression suite:** account and classification invariants, amount precision, refunds, internal transfers, opening balances, negative/zero amounts where supported, UTC vs Asia/Kolkata day boundaries, recurring date rules, pagination, duplicate imports, effective-dated budget changes, backdating, annual reset, card settlement, reservations, goal allocation and owner isolation. Include UI integration and MCP contract tests. Test with anonymised fixtures; do not hardcode the user's actual account IDs.

**Operational/security:** Authenticated access, least privilege, transaction-level ownership checks, encrypted transport, sensible logs without secrets or full card numbers, user-controlled exports/backups, idempotent writes and reconciliation audit history. No secret-bearing credentials in PRD or test fixtures.

## 9. Release plan for intermittent availability

| Release | Ships | Exit gate |
|---|---|---|
| A — Trust | FIN-01 targeted tests, FIN-02 | Exact boundary fix and totals reconcile |
| B — Irregular expenses | BUD-01 positive rollover then annual mode + read parity | Travel/health scenarios pass; legacy budgets unchanged |
| C — Upcoming obligations | PAY-01 initial read calendar, then matching and card statements | Planned and posted obligations never duplicated |
| D — Real funding | GOAL-01, CASH-01, then DEBT-01 | Opening balances, contributions and loan payments reconcile |
| E — Financial planning | PLAN-01 + read parity | Verified available cash and reservations pass invariant tests |
| F — Insights | INS-01, REV-01 | Honest coverage, actionable weekly reviews |
| G — Enhancements | P2/P3 selected by usage | Demonstrated user need before large integrations |

**Definition of done for every story:** requirements met; unit and integration tests; migration safe on existing data; empty/error/unknown states; UI and exposed read contract consistent; concise help text/definitions; user can review results without requiring a manual database edit.

**Open product decisions (before implementation)**
- Whether the current recurring-rule engine has future occurrences and reconciliation; extend rather than duplicate it.
- Whether the existing app supports opening balances, separate bank accounts, goal deposits and withdrawals, or asset tracking beyond the exposed MCP data.
- Rollover deficits: MVP resets negative carry; confirm whether borrowing from next month should become an optional later policy.
- Annual budget period: calendar year initially; fiscal-year customisation later if needed.
- Goal “saved” meaning: earmarked cash, asset current value, contributions, or reported opening amount; select explicit semantics per goal.
- Reserve policy: cover full card outstanding versus only statement due; default conservative full outstanding if verified, avoid double-reservation.
- Confirm the preferred monthly loan commitment and current asset values before using them as actual plan inputs.
- Validate estimates and backlog against the real codebase and existing UX before committing to releases.

## 10. Recommendation to the product owner

Start with a small correctness release, then make rollover budgets the first substantial new feature. The current use case provides an immediate real-world validation: ₹5,000 monthly travel allowance should accumulate for a later trip, and ₹10,900 of necessary health spending should be visible and planned without creating a false behavioural failure. Follow with upcoming payment visibility, then connect actual cash and goals. Avoid adding AI-powered recommendations, additional charts or complex bank integrations until the underlying numbers and funding model are trustworthy.

**No tracker changes were made during preparation.** This proposal assumes a single-user product initially, identifies observed and unverified capabilities separately, and deliberately treats estimates and proposed financial allocations as examples rather than confirmed obligations.
