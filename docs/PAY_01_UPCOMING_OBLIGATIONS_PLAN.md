# PAY-01 · Upcoming obligations

P0 item from the [product roadmap](NEW_FEATURES_PRD.md). Plan index: [P0 implementation plans](P0_IMPLEMENTATION_PLANS.md).

**Goal.** One trustworthy answer to "what must I pay next, and when": every recurring occurrence and
card statement in one list with a stable key, a state and a bucket, where anything already posted is
never also counted as upcoming, and where a payment recorded by hand can be tied to the occurrence it
settles.
**Branch.** `phase/14-obligations`, three merges. **Depends on** [FIN-01](FIN_01_REPORTING_CONTRACT_PLAN.md)
(contract tests, the fixture).
**Size.** L–XL, 12–16 days for slices a–c. The roadmap guessed M–L for the whole item.
**Schema change.** Slice b adds one table; slice c adds two nullable columns to the recurring ledger.

## What exists today

- A rule has a kind, title, fixed amount, category, payment method, frequency, start date, optional
  end date and status. It posts a real transaction on every due date through an idempotent ledger:
  `recurring_occurrences (rule_id, due_date)` is unique, the row is inserted first, and only a returned
  row posts (ADR-0007). The first authenticated request of a user's day materialises everything due;
  an optional cron does the same (ADR-0008).
- Upcoming bills are a pure projection, never stored: `upcomingBills` lists the next 30 days;
  `calendarMonth` and `calendarDay` add projections to posted totals and dedupe against the ledger for
  today (ADR-0016).
- Cards have an opening amount, an opening date and a calculated outstanding as of any day. Statement
  and due days are preferences; nothing records a statement amount or a due date.
- MCP exposes transactions, dashboard summaries and payment accounts. Nothing reads rules, upcoming
  bills or statements.
- A manually entered transaction cannot be tied to an occurrence. If a SIP is recorded by hand while a
  SIP rule exists, the rule posts again on the due date.

Two findings drive the design:

- **The 30-day list ignores the ledger.** `upcomingBills` never loads settled occurrences, so on the
  due day a bill shows "Posts today" and counts in `next30DaysTotals` although its transaction already
  exists (the freshness guard posts before the page's queries run). `calendarMonth` dedupes; the list
  does not. The recurring end-to-end journey depends on the current wording.
- **Future occurrences are never stored.** They have no id and no state, and for an active rule an
  overdue occurrence is practically impossible because the first request of the day posts it. So
  states are mostly derived, and only two actions need storage: skip and link.

## Why it is sliced

The roadmap asks for things the auto-posting engine cannot express. Each slice ships on its own.

| Slice | Ships | Size | Schema | Alone |
| --- | --- | --- | --- | --- |
| a | Obligations read model with keys, states and buckets; the list on the calendar and the dashboard; a read-only MCP tool; fixes the double count | 3–4 days | none | yes |
| b | Card statements with a derived remaining due | 4–5 days | `payment_card_statements` | after a |
| c | Skip, manual link and match suggestions | 5–7 days | `skipped_at`, `linked_at` on the ledger | after a |
| d | Confirm-before-posting rules with estimated or unknown amounts and planned one-offs | not planned | — | needs a decision |

Slice a alone fixes the visible double count and gives the connector the data the roadmap's weekly
review lacks. Slice d is the only part that changes how rules post; **D8** recommends waiting for
PLAN-01, which is the first feature that needs an estimated amount.

## The model (slices a–c)

**Sources.** A rule occurrence, keyed `rule:<ruleId>:<dueDate>` — deterministic, so it is the same
before and after it posts — or a card statement, keyed by its row id.

**States** are derived from the ledger and the transactions unless marked *stored*:

| State | Meaning | Shown by default | In totals |
| --- | --- | --- | --- |
| `scheduled` | Due date ahead, nothing posted | yes | yes |
| `due` | Due today, not posted (a rule whose posting failed) | yes | yes |
| `overdue` | Due date passed, not settled (a statement past its due date; a rule whose posting failed) | yes | yes |
| `partially_paid` | A statement with some repayments applied | yes | remaining due |
| `paid` | Ledger row linked to a live transaction; a statement fully covered | no, except "Posted today" | no |
| `skipped` | *stored:* the user skipped it; or the posted transaction is in Trash or was purged | no | no |
| `cancelled` | Not in a–c. Cancelling a rule removes its future occurrences; a wrong statement is edited or deleted | — | — |

**Buckets:** overdue · due today · next 7 days · next 30 days · later · no due date, then a muted
"Posted today" group that is excluded from every total. An obligation without a due date is never
placed in a dated bucket.

**Totals** are per currency and per bucket. In a–c every amount is `fixed`. A count of obligations
with an unknown due date travels with the totals so a reader can tell "nothing due" from "some things
due, date unknown".

**The one rule that prevents double counting:** a settled occurrence (paid or skipped) is never an
upcoming outflow.

## Slice a — read model, list, MCP

- `src/features/recurring/server/obligations.ts` builds the list from `listRulesWithCategory`,
  `clippedOccurrences` and `listSettledOccurrences` (the existing `listPostedOccurrences`, renamed and
  made to return the linked transaction's id and Trash state, so a trashed or purged generated
  transaction reads `skipped` with its reason). Bucketing and state derivation live in a pure
  `src/features/recurring/obligations.ts`, written test-first. Window: 90 days by default, 366 at most,
  paginated 50 per page with a cursor on bucket, due date and key (undated rows sort last in their
  bucket); totals cover the whole window.
- `obligationDto`: `id`, `source` (`rule`), `title`, `kind`, `isInvestment`, `amountMinor`,
  `amountKind`, `currency`, `dueDate`, `state`, `stateReason`, `bucket`, `ruleId`, category snapshot,
  `postsAutomatically`, and the page's `totals` with `unknownDateCount`.
- The calendar's "Next 30 days" section becomes "Upcoming payments" with the buckets above; due today
  is still highlighted, selecting a bill still opens its rule (AC6.4), and the no-rules explainer stays
  (AC6.5). The dashboard card shows the first four unsettled obligations, overdue first.
- MCP tool `list_upcoming_payments` (read-only, scope `transactions:read` — **D9**): input `from`, `to`,
  `includeSettled`, `limit` up to 25, `cursor`. Output carries `today`, `timeZone`, `items`, `totals`,
  `unknownDateCount`, `nextCursor`. The text summary lists each bucket with its totals and says when
  dates or amounts are unknown. The consent copy for `transactions:read` gains "and upcoming payments".

**Behaviour change.** AC6.2 said a bill due today is marked "Posts today". From now on an occurrence
that has posted reads "Posted today" under its own group and leaves the totals. The journey in
`tests/e2e/recurring.spec.ts` that expects "Posts today" after posting is re-anchored to the new group.

## Slice b — card statements

**Table `payment_card_statements`:** `card_id` with a composite foreign key to `payment_cards
(id, user_id)`, `closing_date`, `due_date` (null), `statement_balance_minor` (signed; a credit is
negative), `minimum_due_minor` (null, informational), `currency`, `revision`, timestamps. Unique on
`(card_id, closing_date)`. Checks: a due date is not before the closing date; the minimum is zero or
more; the currency is INR, as the card table requires.

**Allocation.** A repayment counts against the statement it was meant to pay, so a repayment is
applied to statements whose closing date is before the repayment date, oldest unpaid statement first.
A repayment made before a closing date already reduced that statement's balance and is not applied
again. A pure `src/features/payment-cards/statements.ts` does the allocation, test-first. Per
statement: `appliedMinor`, `remainingMinor`, the applied repayments, and a state (`paid`,
`partially_paid`, `overdue`, `scheduled`).

**Outstanding without a statement.** A card with outstanding debt and no open statement appears once,
in "no due date": "<card> outstanding", amount = outstanding, `dueDate: null`. It never lands in a
dated bucket. The statement form may suggest a due date from the card's due-day preference; the user
confirms it or leaves it unknown.

**Service and UI.** `createStatement`, `updateStatement` (with `expectedRevision`) and
`deleteStatement` (a delete revision is the audit trail — **D10**, no Trash in this release), plus the
read seam `statementObligations`. Entry sits behind the existing `CARD_ENTRY_ENABLED` gate; reads are
always on. Statements are entered and listed in the card's panel on the payment methods screen.

**MCP.** Statement rows appear in `list_upcoming_payments` only for tokens that also hold `cards:read`,
the way `getMcpTransactions` discloses card ids.

**PRD.** AC18.1 and AC18.4 gain statements; the non-goal "statement reconciliation" stays a non-goal
and is reworded to say that entering a statement amount for obligations is not reconciliation.

## Slice c — skip, link, match

**Ledger columns:** `skipped_at` and `linked_at`, both nullable timestamps, with checks that a skipped
row has no transaction and a linked row has one. The materialiser is unchanged: its ledger-first insert
already loses to a pre-existing row, so a skipped or linked occurrence can never post twice.

| Action | Rule | Stored | Revision |
| --- | --- | --- | --- |
| Skip | The occurrence is real (from the engine), on or after `generate_from_date`, and not settled. Insert the ledger row with `skipped_at`. Already skipped: no-op. Already posted: `CONFLICT`. | ledger row | on the rule |
| Unskip | Delete the row. If the date has passed, the occurrence posts with its original date on the next request (the stamp is cleared), and the dialog says so. | — | on the rule |
| Link | Bind a manual transaction: owned, live, same kind and currency, not already linked. The occurrence must be unsettled and on or after `generate_from_date`. Insert the ledger row with the transaction id and `linked_at`; set the transaction's rule and occurrence ids. | ledger row, two transaction columns | on the transaction and on the rule |
| Unlink | Only for a linked row: clear the transaction's ids, delete the row, clear the stamp. A generated occurrence is never unlinked; Trash it instead, which leaves it settled. | — | both |

Linking goes through the transactions repository for the two transaction columns, the precedent being
`src/features/recurring/server/materialize.ts`, which already writes transactions there. A linked
transaction gains the recurring
badge and counts as a fixed cost in the fixed-versus-variable split and the health score, like any
generated bill. Both are intended and tested.

**Calendar.** `calendarMonth` and `calendarDay` switch to `listSettledOccurrences`, so a skipped
occurrence is not projected either. A generated transaction in Trash stays settled (AC6.3) and reads
`skipped` with the reason "posted transaction is in Trash".

**Match suggestions.** For each unsettled occurrence, candidate transactions are live, unlinked, of
the same kind and currency, dated within three days of the due date, and in the same category or of
the same amount. `exact` when amount and date match, otherwise `likely`. Ranking is pure and
test-first; nothing is linked without a tap on "Link".

**Accepted edge.** `deleteRule` refuses a rule with ledger rows, so a rule with only skipped rows must
be cancelled rather than deleted. The existing refusal already points to Cancel; its wording says
"generated" and could be softened.

**MCP.** Reads gain `state` and `stateReason`. Skip and link writes through MCP are deferred
(MCP-01).

## Slice d — deferred

A confirm-before-posting mode on rules: a posting mode, an amount kind (`fixed`, `estimate`,
`unknown`), and occurrence rows that exist before posting with `scheduled`, `paid`, `skipped` and
`cancelled` states and a paid amount. It is the first change to how rules post since Phase 4 and
touches the materialiser, the calendar and the freshness guard. Plan it with DEBT-01 and PLAN-01.

## Tests

**Slice a.** Unit: state and bucket derivation for every combination, including a posted, a trashed
and a purged generated transaction; totals per currency; the unknown-date count; pagination order.
Server: the list and its totals, two-user isolation, the window bounds, and the double count (a rule
due today, materialised, is absent from totals). MCP: schema, service, HTTP discovery of the new tool,
insufficient scope, a token without `cards:read`. Client: buckets, "Posted today", the dashboard card.

**Slice b.** Unit: allocation (single statement, two statements with FIFO, a repayment before the
closing date, overpayment, a credit balance, a statement with no due date). Server: the roadmap's
example (statement 10,000 due 5 January, outstanding 15,000, repayment 4,000: remaining due 6,000,
outstanding 11,000, consumption unchanged); outstanding without a statement sits in "no due date";
`CARD_ENTRY_ENABLED` off blocks entry and allows reads; revision conflicts; two-user isolation, including
a cross-user card id. Client: the statement form with a suggested due date, the list with remaining due.

**Slice c.** Unit: match ranking. Server: skip then materialise posts nothing; skip racing the
materialiser yields exactly one outcome; unskip of a past date posts once with the original date; link
prevents the post; linking a transaction of the wrong kind, currency or owner fails; unlink reposts;
a linked transaction counts as fixed; the calendar shows no projection for a skipped occurrence;
revisions on rule and transaction; two-user isolation on every action. Client: the actions, the
confirmation copy, the suggestions.

**End-to-end.** Re-anchor the recurring journey; add "skip a bill and see it stay skipped" and "link a
manual payment to a bill".

## Tasks

| # | Task | Owner | Order |
| --- | --- | --- | --- |
| a.1 | PRD: F6 rewritten as AC6.1–AC6.9. ADR-0016 amended: "settled" replaces "posted" | ARCH, DOCS | first |
| a.2 | Contract; `listSettledOccurrences`; pure state and bucket module; `upcomingObligations` | BE | after a.1 |
| a.3 | Calendar list with buckets and "Posted today"; dashboard card | FE | after a.2 |
| a.4 | MCP tool: schema, service, registration, description, scope copy, tests | BE | after a.2 |
| a.5 | Server and client tests; re-anchor the recurring journey | TE, FE | after a.3 |
| a.6 | Code review; security review (new MCP tool) | CR, SEC | last |
| b.1 | PRD AC18.1 and AC18.4; table and migration; migration test | ARCH, BE | after a |
| b.2 | Pure allocation, test-first | BE | with b.1 |
| b.3 | Service, server functions, read seam, gate | BE | after b.1, b.2 |
| b.4 | Statement entry and list; card rows in the obligations list | FE | after b.3 |
| b.5 | MCP rows for card-scoped tokens; isolation tests | BE, TE | after b.3 |
| b.6 | Code and security review | CR, SEC | last |
| c.1 | PRD: note on A4. ADR-0007 amended | ARCH, DOCS | after b |
| c.2 | Ledger columns and migration | BE | after c.1 |
| c.3 | Skip, unskip, link, unlink with revisions; server functions | BE | after c.2 |
| c.4 | Match suggestions | BE | with c.3 |
| c.5 | Row actions, confirmations, suggestions; "Remove link" in the transaction detail | FE | after c.3 |
| c.6 | Concurrency, calendar interplay and isolation tests | TE | after c.3 |
| c.7 | Code, architecture and security review (the ledger is Phase 4 territory) | CR, ARCH, SEC | last |

## Acceptance criteria

| Roadmap criterion | Met by |
| --- | --- |
| ₹73,500 of SIP occurrences linked to four recorded contributions read as paid and are not upcoming | c (link); a (settled is never upcoming) |
| Statement 10,000 due 5 January, outstanding 15,000, repayment 4,000: 6,000 remaining due, 11,000 outstanding, no phantom spending | b |
| Reprocessing a rule cannot duplicate an occurrence or a posted transaction | Existing race tests; c re-asserts with a skipped and a linked occurrence |
| Manual edits, partial settlement, skip and overdue states persist and appear in later forecasts | c (skip, link); b (partial settlement, overdue) |
| The December card balances do not become "due this week" without a due date | a (buckets); b ("no due date") |

## Verify manually

- Create a rule starting today and open the calendar: it is under "Posted today", not in the upcoming
  totals. A rule starting next week is under "Next 7 days".
- Enter a statement for a card, pay part of it, and check the list shows the remaining due and the
  card shows the lower outstanding; spending is unchanged.
- Record a SIP by hand, then link it to its occurrence from the list; the rule does not post again.
- Skip a bill; it disappears from the list and the calendar, and stays gone after a reload.

## Risks

- **AC6.2 changes meaning** on the due day. Intended, and the roadmap asks for it.
- **FIFO attribution is a presentation choice.** Two unpaid statements with a large repayment could be
  attributed differently by an issuer. Totals are unaffected.
- **Skip racing the materialiser.** Both insert the same unique key; whichever commits first wins and
  the other reports a conflict. Tested.
- **A linked manual transaction becomes a fixed cost.** Explained in the confirmation.
- **A wrong statement misstates what is due** until it is corrected. The list links straight to it.
- **Caps.** The rules page caps at 200 rules, projections at 500 and day entries at 500
  ([backlog](BACKLOG.md) #34). The obligations list paginates; the calendar keeps its caps.

## Rollback

Slice a is a read model; revert the commit and restore the journey's wording. Slice b's table can
stay; the previous build ignores it, and entered statements are not lost. Slice c's columns can stay.
A ledger row with `skipped_at` still blocks a post under the previous build, which is the safe
direction, but that build would show the occurrence as a projection again because it only knows
"posted".
