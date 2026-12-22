# BUD-01 · Rollover and annual budgets

P0 item from the [product roadmap](NEW_FEATURES_PRD.md). Plan index: [P0 implementation plans](P0_IMPLEMENTATION_PLANS.md).

**Goal.** A budget can carry unused allowance into the next month or cover a whole year, so an
irregular trip or medical bill is measured against what was planned for it rather than against one
month. Existing budgets behave exactly as they do today until their owner opts in.
**Branch.** `phase/13-budget-periods`. **Depends on** [FIN-02](FIN_02_BUDGET_STATUS_PLAN.md) (the status
function and the reason field).
**Size.** L, 7–10 days: slice a (rollover) 4–6, slice b (annual) 2–3, plus review.
**Schema change.** Three added columns on `budgets` with defaults; one migration.

## What exists today

- A budget is one row per category per month: `amount_minor > 0`, `effective_from` is that month's
  first day, `archived_at` removes it. For a viewed month, `listEffectiveForMonth` picks the row with
  the greatest `effective_from` not after it.
- `setBudget` defaults to the current month and refuses earlier ones. A second change in the same month
  updates that month's row, so earlier months keep their value (AC8.3). Every change writes a revision.
- Spent is the month's signed consumption for the category: `sum(signedExpenseMinor)` where
  `isSpending`. Repayments and contributions are excluded; a refund is negative in the month received.
- `budgetProgressForMonth` is the only seam the dashboard, insight rules, health score and MCP read.
- Nothing derived is stored. This is [backlog](BACKLOG.md) #10.

## Scope

**In, slice a (rollover):** a period kind per budget · positive carry-forward with an explicit opening
allowance and an optional cap · the breakdown on the card, the dashboard and MCP · the closed-month
warning.
**In, slice b (annual):** an annual limit on the calendar year with year-to-date spend, a monthly
funding suggestion and pace.
**Out:** borrowing from next month after a deficit · a year that does not start in January · manual
allowance adjustments (the roadmap's "adjustment" has no source in this release, so the contract omits
it rather than carrying a field that is always zero) · linking carried allowance to real cash
(GOAL-01, PLAN-01) · budget writes through MCP.

## Model

**Terms.** *Base* is the configured limit. *Carry-in* is unused allowance brought from the month
before. *Allowance* is what spend is compared with. *Carry-out* is what goes to the next month.

1. Every budget row has one of three periods: `monthly` (reset, the default), `rollover` or `annual`.
   They are mutually exclusive. A fixed commitment is not a period; it is the category's `is_fixed`
   flag, used for wording only.
2. A *rollover run* is a contiguous block of rollover rows for one category. It starts at the first
   rollover row after a row of another period, or after a gap. Months before the run never contribute.
3. The run's first row carries an explicit *opening carry-in* (default zero). It is typed by the user,
   never computed from earlier months.
4. For each month of the run: allowance = carry-in + base; carry-out = max(0, allowance − spend), then
   clipped to the row's cap when one is set. Only positive remainder carries. A deficit is visible in
   that month's history and resets to zero next month.
5. An `annual` row limits the calendar year that contains the viewed month. Spend is counted from
   1 January through the end of the viewed month, including months before the row existed. The
   allowance is the limit; there is no monthly cap and nothing carries.
6. Status, remaining and the reason compare spend with the allowance, through the FIN-02 function.
7. All of it is derived when the month is read: the row history and one grouped spend-by-month query
   go into a pure fold. Nothing is stored.

The roadmap's fixtures, in paise:

| Case | Rows | Spend | Result |
| --- | --- | --- | --- |
| Travel starts January, base 5,000, opening 0 | one rollover row | January 0, February 0, March 12,000 | March: carry-in 10,000, allowance 15,000, carry-out 3,000. April: allowance 8,000. |
| First month over | one rollover row, base 5,000 | December 5,991.82 | Over by 991.82, no carry-in. January starts at 5,000. |
| Annual travel 60,000 | one annual row | March 12,000 | 48,000 left; suggestion 5,000 a month. |
| Health with a carry | one rollover row, base 5,000 | March 10,900 | Allowance 15,000, 4,100 left. The card says the allowance is not cash. |
| Backdated January purchase | as above | January 2,000 | March carry-in falls to 8,000; every month agrees. |
| Switch mid-year | monthly rows January to November, rollover from December | — | December carry-in is 0. Nothing is fabricated. |

## Decisions

- **D4 — derived on read.** A stored period table would go stale on every backdated edit and need
  invalidation from the transactions feature; a trigger would put business logic in the database. The
  fold reads a handful of rows per category and one indexed aggregate. Reversing this later is cheap:
  the same fold would fill and refresh a stored table, so no work is lost.
- **D5 — period switches default to the next month; amount edits keep the current month.** A period
  changed mid-month has ambiguous carry. The server still accepts the current month when a client
  sends it.
- **D6 — annual means the calendar year, spend counted from 1 January.** Excluding earlier months
  would let an over-limit year read as on track. The switch defaults to next January; choosing the
  current year is deliberate and the preview shows the year-to-date spend.
- **D7 — `budgetMinor` on the wire is the allowance.** It is what the status was computed against.
  `baseMinor`, `carryInMinor` and the rest carry the parts. A reader that ignores the new fields still
  compares spend with the right number.

## Schema and migration

`src/db/schema/budgets.ts` and a new `budgetPeriodKind` enum derived from a tuple in a new
`src/features/budgets/contracts.ts` (the recurring feature's pattern):

| Column | Type | Rule |
| --- | --- | --- |
| `period_kind` | `budget_period_kind`, not null, default `monthly` | Existing rows keep their behaviour. |
| `opening_carry_minor` | `bigint`, not null, default 0 | Zero unless the row is rollover. |
| `carry_cap_minor` | `bigint`, null | Null means uncapped; only on rollover rows; greater than zero when set. |

One migration adds the type, the columns and three checks (ranges, and "rollover, or opening 0 and no
cap"). This is a new type, not an enum addition, so one file is expected; if drizzle-kit emits two,
keep their order. Read the SQL and drop any `"public".` qualifiers
([backlog](BACKLOG.md) #41). Extend `tests/server/migrations.server.test.ts` to assert the new columns
and defaults at head, and that a populated schema keeps its rows.

## Contracts

`budgetProgressDto` gains:

| Field | Monthly | Rollover | Annual |
| --- | --- | --- | --- |
| `periodKind` | `monthly` | `rollover` | `annual` |
| `baseMinor` | the limit | the limit | the limit |
| `budgetMinor` | allowance | carry-in + base | the limit |
| `carryInMinor` | 0 | computed | 0 |
| `spentMinor` | this month | this month | year to date |
| `carriesOutMinor` | null | computed | null |
| `annualMonthsElapsed` | null | null | 1 to 12 |
| `monthlyFundingMinor` | null | null | limit ÷ 12, rounded to the paisa |

The rounding uses `mulDivRound`, moved from the health score to `src/lib/money.ts`, its natural home,
and re-exported from the health score so its tests are untouched. Budgets then do not import the
health-score feature.

For an existing monthly budget every new field is a constant, so the wire is unchanged for current
users. `setBudgetInput` gains `periodKind`, `openingCarry` (raw amount string) and `carryCap` (raw
string or null). `budgetPeriodKindSchema` is exported for the health score and MCP schemas to reuse.

## Service rules

- Omitted fields are copied from the row that would otherwise govern that month: the row already
  stored for it, or else the latest earlier row. A new row never copies an opening carry. So an
  amount-only edit of a rollover budget stays rollover with its cap.
- An opening carry above zero is accepted only on a row that starts a run: its period is rollover and
  no rollover row is in force in the month before. Otherwise `VALIDATION` on `openingCarry`.
- A cap is accepted only on a rollover row.
- `unchanged`, the revision diff and Trash restore compare and record the three new fields. Restore
  keeps them, so a restored row resumes exactly the months it governed.
- Investment categories stay excluded when investment reporting is on.

## The pure fold

New `src/features/budgets/periods.ts`, no SQL, written test-first. Input: the viewed month, the
category's rows up to it, spend per month and currency. Output: the period fields above. It walks
months with `shiftMonth`, adds with `sumMinor` so an overflow throws, and never uses a float.
`buildBudgetMonth` takes the fold's results as an optional third argument; without it everything is
monthly, so its existing tests and callers are untouched.

## Read path

`buildMonthView` runs today's two statements, then, only for categories whose current row is rollover
or annual: `listHistoryForCategories` (their non-archived rows up to the month) and
`listSpentByCategoryMonth` (spend grouped by month, currency and category, from the earliest run start
or 1 January). Two new repository functions; the existing index on `(user_id, category_id,
effective_from)` serves the first. A user with only monthly budgets runs exactly today's queries.

## Readers

| Reader | Change |
| --- | --- |
| Budget dialog | Period control with one line of help each · amount label follows the period · effective month per D5 · opening carry, shown only when the row starts a run · optional cap · a preview computed client-side from the page's current spend. |
| Budget card | "₹5,000.00 this month + ₹10,000.00 carried in = ₹15,000.00 allowance", spend, and either "₹4,100.00 left · carries forward" or "₹991.82 over — nothing carries to next month". Annual: limit, used this year with months elapsed, left, about ₹5,000.00 a month, and used versus elapsed percentages. A standing line: carried allowance is permission to spend, not money set aside. |
| Dashboard strip | Rollover shows "includes ₹10,000.00 carried in"; annual shows "year to date". |
| Insight rule | `ruleBudgetDto` gains `periodKind` and `carryInMinor`. Copy: "budget allowance (₹10,000.00 carried in)" or "annual budget, year to date". |
| Health score | No change beyond FIN-02: status already compares against the allowance, so a funded rollover trip is within plan. |
| MCP | Each budget row gains `periodKind`, base, carry-in, carry-out, months elapsed and monthly funding, each with a display string. Text line follows. |
| Transaction dialog | See below. |

## Backdated edits

Because the allowance is derived, a transaction dated in an earlier month changes later carry-ins the
moment it is read; the existing invalidation of every budgets query on a transaction change refreshes
them. **D11:** add a non-blocking warning to the add and edit forms when the chosen date is in an
earlier month than today: "This date is in a closed month. Past reports and any carried budget
allowance from that month onward are recalculated." It follows the existing likely-duplicate warning.
MCP writes with past dates need no change; reads reflect them.

## Demo seed

Add one rollover budget with a small opening carry so the breakdown is visible in demo data. The other
slots are unchanged.

## Tests

**Unit** (`tests/unit/budgets/periods.test.ts`, test-first): the seven fixtures above · cap, including a
cap below the carry-in · opening carry above zero · a refund-heavy month with negative spend · a run
interrupted by a monthly row, then rollover again · an amount change mid-run · a restored older row
extending a run backwards · December to January for both kinds · leap-year February · archived rows ·
currency separation · overflow throwing. Plus `buildBudgetMonth` with and without the fold.

**Server** (`tests/server/budgets-periods.server.test.ts`), with `now` injected to move between months:
history through `setBudget` and `listForMonth` · the backdated purchase · the same status through
`monthInsights`, `healthScore` and the MCP summary · validation (opening carry on a continuing run or a
non-rollover row, cap on a non-rollover row) · inheritance on an amount-only edit · revisions · Trash
restore · two-user isolation · the [FIN-01](FIN_01_REPORTING_CONTRACT_PLAN.md) fixture unchanged for
monthly budgets.

**Client:** dialog fields and their visibility rules, the preview, the card breakdown for all three
periods, the closed-month warning. **End-to-end:** one step in `tests/e2e/budgets.spec.ts` — set a
rollover budget, move to the next month, see the carried allowance.

## Tasks

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| 4.1 | PRD: A9, AC8.1–AC8.3, new AC8.7–AC8.10. ADR-0019 (derived allowance). Architecture §4 and §8 | ARCH, DOCS | first |
| 4.2 | Contracts tuple, schema columns, migration (read, normalised), migration test | BE | after 4.1 |
| 4.3 | `src/features/budgets/periods.ts` test-first with the fixtures | BE | with 4.2 |
| 4.4 | DTO and input fields; validation; service rules; revisions | BE | after 4.2 |
| 4.5 | Repository history and spend-by-month; `buildMonthView` wiring | BE | after 4.3, 4.4 |
| 4.6 | Insight rule, dashboard strip, MCP fields and text | BE, FE | after 4.5 |
| 4.7 | Budget dialog, preview and card (slice a, then annual) | FE | after 4.4 |
| 4.8 | Closed-month warning in the transaction dialog | FE | with 4.7 |
| 4.9 | Server, client and end-to-end tests; seed | TE, FE | after 4.5, 4.7 |
| 4.10 | Code review and architecture review; root `AGENTS.md`, architecture and glossary | CR, ARCH, DOCS | last |

Slice a is tasks 4.1–4.10 with rollover only; slice b reopens 4.3, 4.6, 4.7 and 4.9 for annual.

## Acceptance criteria

- The seven fixtures above pass as unit tests, and the first, second and fourth also pass through the
  services.
- Existing monthly budgets return identical output before and after the migration.
- Switching a budget from monthly to rollover never invents earlier carry.
- A backdated purchase changes later carry-ins, and every reader shows the same new values.
- Boundary cases pass: month and year transition, leap year, archived category, refunds, opening
  carry, cap, overflow, historical edits.

## Verify manually

- Set Travel to carry forward with a ₹5,000 monthly amount. Record nothing for two months (or move
  the month forward on a test account): the third month shows ₹15,000.00.
- Spend ₹12,000 in that month: ₹3,000.00 carries. Add a ₹2,000 purchase dated to the first month: the
  carried amount falls by ₹2,000 on every later month.
- Change a monthly budget to annual in December: the effective month defaults to January.

## Risks

- Viewing a future month shows a projected allowance that assumes no further spend. The card labels
  such months "projected".
- The fold reads one more aggregate for users with rollover budgets. The guard is the existing date
  index; cap nothing silently — an unreasonable history should fail loudly, not miscompute.
- Two features change one wire shape. FIN-02 lands first; this plan only adds nullable-or-constant
  fields.
- Known limitation, accepted at review: the dialog's annual preview shows the year-to-date spend only
  when EDITING an annual row (the wire carries it there). A fresh switch to annual cannot show YTD
  client-side because no annual fold exists for that category yet; the preview then shows the funding
  figure only. A follow-up could put the month's YTD on the unbudgeted read.

## Rollback

Columns and defaults stay; redeploying the previous build ignores them. Rows created with rollover
or annual keep their values and simply read as monthly until the feature returns. No data is lost and
no migration is destructive.
