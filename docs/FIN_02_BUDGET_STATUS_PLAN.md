# FIN-02 · Budget status at the limit, and explanations

P0 item from the [product roadmap](NEW_FEATURES_PRD.md). Plan index: [P0 implementation plans](P0_IMPLEMENTATION_PLANS.md).
**Status: done** — slice a implemented on `phase/12-trust` and merged to `main` on 22 December 2026,
completing Release A; tasks 2.1–2.8 inclusive. The owner approved D1 (full credit for an exactly-met
budget) and D2 (keep the 80 % constant; no configurable threshold in slice a). Gate:
`tests/server/budget-at-limit.server.test.ts` holds the roadmap's December to the new state on every
reader; `pnpm check`, the full `pnpm test` and `pnpm test:e2e` are green; the code review is closed
and the security review of the MCP change found nothing to fix.

**As built, where the plan left room:**
- The budgets page sorts over → at limit → warning → ok as planned. Insight cards order by urgency
  instead — overruns, then warnings by spend, then the at-limit note — so a large warning is never
  pushed below a small budget's note (a code-review finding).
- The page prints the coverage share to one decimal (79.7 %); the wire carries 79.66 %.
- A budget's reason is printed on the page for warning and at-limit rows; OK and over rows already
  state themselves in their amount line ("₹X left", "Over by ₹X").
- Coverage is summed from the per-category totals SQL already produced. A currency whose spending
  cannot be totalled as a safe integer is omitted from the figure rather than failing the page.
- In the health score, "Budgets on track" includes at-limit budgets, a separate "At limit" input row
  is always shown, and the reason gains one sentence only when an at-limit budget exists — so the
  text is unchanged for everyone else.

**Goal.** A budget spent to exactly its limit reads "At limit" (or "Paid in full" for a fixed
commitment), never "Over" — on the budgets page, the dashboard strip, insight cards, the health score
and MCP — and every budget row says in words why it has its status.
**Branch.** `phase/12-trust`, second half, after [FIN-01](FIN_01_REPORTING_CONTRACT_PLAN.md).
**Size.** S, 2–3 days. Slice b adds one day. **Schema change.** None for slice a.

## What exists today

`budgetStatus(spentMinor, budgetMinor)` in `src/features/budgets/status.ts` is the one integer-exact
implementation. It returns `ok` below 80 %, `warning` from 80 %, and `over` from exactly 100 %
("100 % exactly IS over", by AC8.2). One computed value reaches:

| Reader | File | What a user sees at exactly 100 % |
| --- | --- | --- |
| Budgets page | `src/features/budgets/components/budgets-page.tsx` | An "Over" badge on a red-tinted card that also says "Fully spent". |
| Dashboard strip | `src/features/insights/components/budget-strip.tsx` | An "Over" badge. |
| Insight card | `src/features/insights/rules/budget-warning.ts` | A critical card: "budget exceeded — ₹0.00 over". |
| Health score | `src/features/health-score/score.ts` (`budgetDisciplineComponent`) | Zero credit out of 20 for that budget. |
| MCP | `src/features/mcp/schema.ts`, `getMcpDashboardSummary` | `status: "over"`, "₹0.00 left". |
| Demo seed | `src/db/seed.ts` (`budgetAmount`) | Its "over" example is built at exactly 100 %. |

The status is computed, never stored. The unbudgeted list (AC8.5) already covers the roadmap's "not
configured" state. Categories carry an `is_fixed` flag (AC2.7).

## Scope

**In (slice a):** the `at_limit` state · a server-composed reason on every budget · "Paid in full"
wording for fixed categories · no insight card for a fixed commitment at its limit · full health-score
credit at the limit · an unbudgeted-coverage figure and an exclusions line · MCP parity · seed.
**In (slice b, optional):** a configurable warning threshold.
**Out:** zero-limit budgets (not representable), changes to the 80 % line in slice a, budget periods
([BUD-01](BUD_01_ROLLOVER_BUDGETS_PLAN.md)), the wider health-score redesign (INS-01).

## Decisions

- **D1 — at the limit earns full credit in the health score.** A paid commitment reading as a failure is
  the P0 problem. The score is computed when it is read and never stored, so nothing needs backfilling;
  a user with exactly-met budgets simply sees a higher score. Score versioning waits for INS-01.
- **D2 — keep 80 % fixed in slice a.** See slice b.
- **D3 — "fixed commitment" is the category's `is_fixed` flag.** It already means "predictable cost"
  to the fixed-vs-variable chart and the health score, and it is editable in the category dialog. A
  per-budget flag can be added later without migration pain.

## 1. The status function (BE)

```ts
export function budgetStatus(spentMinor: number, budgetMinor: number): BudgetStatus {
  // A stored budget is always positive, so this is unreachable through the API;
  // it keeps the function total for the roadmap's zero-budget rule.
  if (budgetMinor <= 0) return spentMinor > 0 ? 'over' : 'ok'
  if (spentMinor > budgetMinor) return 'over' // above 100 %
  if (spentMinor === budgetMinor) return 'at_limit' // exactly 100 %
  if (spentMinor >= budgetWarningFloor(budgetMinor)) return 'warning' // 80 % to under 100 %
  return 'ok'
}
```

`budgetStatusSchema` becomes `z.enum(['ok', 'warning', 'at_limit', 'over'])`; the health score's
`healthBudgetStatusDto` and MCP's `dashboardSummaryDto` reuse it instead of repeating the list. A month
whose refunds exceed its purchases has negative spend and is `ok`.

## 2. The reason on every budget (BE)

`buildBudgetMonth` (`src/features/budgets/assemble.ts`) fills a new `reason` string, composed with
`formatMoney` so it is final text on the wire, the way health-score reasons are:

| Status | Reason |
| --- | --- |
| `ok` | "₹7,987.49 left of ₹20,000.00." |
| `warning` | "₹74.49 left of ₹8,000.00 — 80 % or more used." |
| `at_limit`, fixed | "Paid in full — exactly the ₹10,000.00 planned. Not an overrun." |
| `at_limit`, other | "Fully used — ₹10,000.00 of ₹10,000.00. Anything more is over." |
| `over` | "₹991.82 over the ₹5,000.00 limit." |

`budgetProgressDto` gains `reason` and `categoryIsFixed`. `listEffectiveForMonth` already joins
categories, so the flag is one more selected column. Sort order becomes over, at limit, warning, ok.

## 3. Readers (BE, FE)

| Reader | Change |
| --- | --- |
| `src/features/budgets/components/budget-status.ts` | `at_limit` style: label "At limit", `badge-info`, `progress-info`, no row tint. |
| Budgets page card | Badge "At limit", or "Paid in full" when `categoryIsFixed`. The amount line reads "Fully used — nothing over". The reason is shown under it. |
| Dashboard strip | Unchanged code; picks up the new style. Progress-bar label follows. |
| Insight rule | `ruleBudgetDto` gains `categoryIsFixed`. `over` stays critical, `warning` stays warning. `at_limit` on a non-fixed category is an informational card ("budget fully used … exactly at the limit"); `at_limit` on a fixed category produces no card. Card text and the rule's `reason` line say "budget" instead of "monthly budget" so BUD-01 need not rewrite them. |
| Health score | Counts `at_limit` with `ok` for full credit. The inputs list gains "At limit", and the reason says a budget used exactly to its limit earns full credit. |
| MCP | `status` enum, `reason`, `categoryIsFixed`, and a `budgetCoverage` array (below). The text line appends the reason. Tool description updated. |

## 4. Coverage and exclusions (BE, FE)

`BudgetMonth` gains `coverage`: per currency, budgeted spend, unbudgeted spend and the ratio as a
display float. It is pure arithmetic on rows `buildBudgetMonth` already holds, so it matches the list by
construction. For the roadmap's December it reads 79.66 % (₹42,683.05 of ₹53,583.05).

The budgets page shows, above the lists: "Budgets cover 79.7 % of this month's spending (₹42,683.05 of
₹53,583.05). ₹10,900.00 has no budget." and one static line: "Budgets track consumption only.
Investment contributions and card repayments are never counted." Spend in archived categories is in
neither figure, as today (AC8.6).

## 5. Demo seed (BE)

Slots become over, at limit, warning, ok. "Over" sets the limit to 80 % of spend (125 % used) instead of
equal to it; "at limit" keeps the equal limit. `statusWord` learns the new value.

## 6. Slice b — a configurable warning threshold (optional)

Only if the owner wants it. Adds `users.budget_warning_percent integer not null default 80` with a check
from 1 to 99, one additive migration, a select in Settings, and a third parameter on `budgetStatus`.
`budgetWarningFloor` generalises without floating point or overflow: for `t` percent, the threshold is
`floor(budget / 100) × t + ceil((budget mod 100) × t / 100)`, whose largest intermediate is
`9 × 10^13 × 99`, inside the safe range. The month view does not load settings today; it would call
the existing `getBudgetSettings` once (it already returns the time zone and the investment flag), so
the value reaches every reader through the one seam. MCP returns the threshold. The
`BUDGET_WARNING_NUMERATOR` constants and the test that pins them to 4 and 5 are replaced.

## Tasks

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 2.1 | PRD: AC8.2 states, AC8.4 cards, AC16 at-limit credit | DOCS | first |
| 2.2 | Status function and enum (TDD); reason, fixed flag and coverage in `buildBudgetMonth` (TDD) | BE | after 2.1 |
| 2.3 | Insight rule, health score, MCP: schema, service, text and description | BE | after 2.2 |
| 2.4 | Styles map, budgets page card and coverage line, dashboard strip labels | FE | after 2.2 |
| 2.5 | Update the tests that encode "100 % is over"; add the new cases | TE | with 2.3, 2.4 |
| 2.6 | Seed slots; client tests; one end-to-end step for at-limit in `tests/e2e/budgets.spec.ts` | FE | after 2.4 |
| 2.7 | Architecture §8 budget paragraph; implementation plan Phase 6 acceptance marked superseded | DOCS | last |
| 2.8 | Code review; security review of the MCP change | CR, SEC | last |

Tests that currently assert the old boundary and must change: `tests/unit/budgets/status.test.ts`,
`tests/unit/budgets/assemble.test.ts`, `tests/unit/insights/rules-budget.test.ts` and the other insight
rule suites, `tests/unit/health-score.test.ts`, `tests/server/budgets-edge.server.test.ts` (the `At100`
case), `tests/server/budgets.server.test.ts`, `tests/server/insights.server.test.ts`,
`tests/server/health-score.server.test.ts`, `tests/server/mcp.service.test.ts`,
`tests/client/budgets-page.test.tsx`, `tests/client/health-score.test.tsx`, and the MCP schema and HTTP
suites.

## Acceptance criteria

- Pocket Money ₹10,000 of ₹10,000 is "At limit", not "Over", on every reader, and earns full credit.
- Travel ₹5,991.82 of ₹5,000 is over by ₹991.82, with a critical card.
- Health ₹10,900 appears as unbudgeted, and the coverage line reads 79.66 % for the roadmap's month.
- Food & Dining ₹7,925.51 of ₹8,000 shows ₹74.49 left.
- The function is total for a zero budget: no spend is not an overrun, positive spend is over.

## Tests required

Unit: the four boundaries (under 80, exactly 80, under 100, exactly 100, above 100) including budgets not
divisible by 5 · zero budget · negative spend · every reason string · sort order · coverage arithmetic ·
an insight rule table (fixed and not fixed × four statuses) · health-score credit. Server: at-limit
through `listForMonth`, `monthInsights` and `healthScore` on the same fixture · MCP summary and text ·
two-user isolation. Client: badge text, "Paid in full", coverage line, strip label.

## Verify manually

- Set a budget equal to this month's spend on a category: "At limit", no red tint, no critical card.
- Mark the category fixed and reload: "Paid in full", no card at all.
- Dashboard strip and the connector's summary show the same status and reason.

## Risks

- The status is a wire value. The only external consumer is the ChatGPT connector, which reads text and
  structured output; a new enum value is additive there.
- Scores rise for anyone with exactly-met budgets. Intended.
- Copy lives in three places (page, strip, cards). The reason string from the server is the single
  source; components render it rather than recomposing.

## Rollback

Revert the commit. Slice a stores nothing new. Slice b's column can stay; an unused column is harmless.
