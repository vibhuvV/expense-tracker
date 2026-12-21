# Credit card spending and repayments

Implementation sequence for [Expense Tracker](IMPLEMENTATION_PLAN.md).
The goal is to count purchases once, explain cash movements and show card debt from a chosen date.
Users can start with their first month of tracking and never enter earlier purchases.

## Reporting contract

Cash & Bank is a single built-in default. It has no stored or displayed balance.
Each card has a name, an opening date and an opening amount owed (explicit zero allowed).
Optional statement and due days run from 1 to 31. Store them as preferences only.
Outstanding includes unbilled activity. Never present it as a statement amount due.

| Recorded event | Income | Spending | Cash & Bank flow | Card debt |
| --- | ---: | ---: | ---: | ---: |
| Salary | + | 0 | + | 0 |
| Cash & Bank purchase | 0 | + | − | 0 |
| Card purchase, fee or interest | 0 | + | 0 | + |
| Repayment from Cash & Bank | 0 | 0 | − | − |
| Card purchase refund | 0 | − | 0 | − |
| Opening amount owed | 0 | 0 | 0 | Initial value |

The authoritative sign table has since moved to [Architecture §8, "Reporting
contract"](ARCHITECTURE.md) (FIN-01) — the table above is the original proposal, kept for the
plan's history.

Use the event date in the user's calendar. Net savings remains income less spending under
current category rules. Leave investments and SIP classification unchanged. Cash flow covers
recorded movements only. Mark it incomplete when expenses have unknown payment methods.
Keep Net Worth snapshots entirely manual. A future comparison can show a calculated amount
beside a dated snapshot after explicit account linking. Never add both to liabilities.

## Starting in December

1. For each card, obtain the total owed immediately before activity on 1 December, including
   unpaid and unbilled purchases. A bill payment alone cannot establish this amount.
2. Enter that opening amount once. Review each existing bill expense and convert the principal
   in place to a repayment for the correct card. Record any separately identifiable new fees
   as expenses only once. Leave mixed entries for manual review.
3. Assign December purchases to their cards or Cash & Bank. Compare each calculated balance
   against the issuer at the same cutoff, accounting for pending transactions.
4. If the opening figure is unavailable, start on a later day with a known opening figure.
   Earlier repayments still appear in cash flow and history. Earlier purchases still count as
   spending. Neither changes debt from the opening date forward. Show earlier debt as unknown.
   Apply this same rule to optional backfilled history and warn before changing the cutoff.

Example in INR, using fictional data. A card opens December owing 12,000. A 10,000 repayment
and a 3,000 purchase leave 5,000 owed. December spending is 3,000 and cash flow is −10,000.
Paying 5,000 in January clears the debt and contributes zero to January spending.

## Delivery sequence

### 1. Define contracts and introduce storage

Migration `0012_payment_cards` creates the card table. Migration `0013_repayment_kind`
adds the transfer enum value, and `0014_transaction_payments` adds transaction and
recurring payment fields with ownership and payment checks. The migration runner commits
one file at a time so PostgreSQL can use the enum value in the later constraints.

- [x] Update the PRD transfer exclusion and document the narrow repayment scope in [ADR-0018](DECISIONS/0018-credit-card-repayments.md).
      Define transaction variants and API contracts before building forms.
- [x] Add a user-owned payment cards table in src/db/schema with archive metadata, signed
      opening paise, currency, opening day and optional cycle days. Collect no credentials
      or full card numbers. Keep setup independent of Net Worth.
- [x] Extend transactions with payment method (cash_bank or card), nullable card reference
      and a transfer kind. For this release the transfer source is always Cash & Bank and
      the selected card is the destination. Store one row per repayment. Require categories
      for income and expenses, forbid them for transfers. Keep amounts positive. Model a
      refund as a flagged expense with a negative reporting contribution and original category.
- [x] Enforce valid combinations with database checks and service validation. Use composite
      card and user foreign keys. Retain unknown methods for legacy expenses. Default only
      new ordinary entries. Preserve unknown on unrelated edits. Extend recurring rules
      with the same method and card reference for new occurrences.
- [x] Generate and inspect Drizzle SQL. Commit the enum addition in a separate database
      transaction before referencing it in constraints. Rehearse on empty and populated
      databases. Verify unchanged row counts, IDs, revisions and existing report totals.

### 2. Make every reader safe before enabling writes

- [x] Implement the table above in shared reporting logic and SQL projections. Audit all
      two-kind assumptions, category joins, filters, totals and pagination under transactions,
      insights, budgets, health-score, simulator, goals and MCP. Use explicit kinds. Retain
      uncategorized transfers in history, trash, search and CSV with source and destination.
- [x] Calculate debt per user, currency and card from opening plus active signed movements
      from opening day through the selected day inclusive. Exclude future and deleted rows.
      Display negative debt as available credit from overpayment. Show debt and credits
      separately across cards. Never offset one card's debt with another card's credit.
- [x] Use integer paise, safe aggregate checks and user-local dates. Add dashboard cash flow
      separately from spending and savings. Surface unassigned expenses with a review link.

### 3. Implement entry, repayment and corrections

- [x] Build card settings, a card overview and a Pay card action. Default new expenses to
      Cash & Bank. Show the selected card on purchases and require a destination on transfers.
      Allow partial, repeated and advance payments. Warn on likely duplicates without blocking.
- [x] Implement owned service mutations with revisions in the same transaction. Refresh all
      affected dates and cards after edits, reassignment, deletion, restore or opening changes.
      Block archival until debt or credit is resolved and active recurring rules are reassigned.
      Preserve archived names on historical entries.
- [x] Materialize recurring purchases with their method exactly once. Never schedule a payment
      from a due day. Record refunds on receipt against the original card and category, including
      partial refunds. Allow prior-period purchases without requiring a historical purchase row.
- [ ] Extend MCP account discovery, single and bulk writes, filters, output and dashboard.
      MCP can list payment accounts, assign payment methods in reviewed batches, and preview,
      apply or undo a historical repayment conversion. Existing read tools filter by kind
      and payment method and show cash flow. Card IDs are visible only with a card grant.
      Card-aware creation and statement setup remain to be implemented. Existing income
      and expense creation requests keep their original behavior.

### 4. Review historical payments and release

The [operator repair script](CARD_PAYMENT_REPAIR.md) supports a scoped scan,
preview, apply and reviewed undo. Keep `CARD_REPAYMENT_WRITES_ENABLED=false` until
staging verification and historical review. Ship compatible readers with
`CARD_ENTRY_ENABLED=false`, then enable card setup and entry after staging verification.
Existing card history, balances and reports remain readable when entry is disabled.
Existing recurring rules continue to post with their saved payment method.

- [x] Suggest candidates by category or notes only. Preview date, amount, destination and
      report changes. Require explicit selection. Preserve ID, amount, date, tags and notes.
      Save prior category and method in revision history. Reject stale, deleted, recurring
      or already converted rows. Make retries safe and provide a reviewed undo.
- [ ] Test on synthetic fixtures, then deploy storage and compatible readers with writes off.
      Verify all clients and recurring workers before enabling new writes. Offer review after
      card setup. Never run a global historical reclassification.
- [ ] On failure disable new writes and retain compatible readers. Undo confirmed conversion
      errors individually with revisions. Avoid reverting to a binary that misreads transfers.

## Release checks

- [ ] Unit tests cover the worked example, month boundaries, multiple cards, unknown methods,
      past and future entries, fees, refunds, overpayment and opening-day inclusivity.
- [ ] PostgreSQL service tests cover two-user isolation, migration compatibility, edits across
      dates and cards, concurrent conversion, undo, trash, restore and recurring retries.
- [ ] Browser and MCP tests verify the same totals after purchase, partial payment and refund.
      Verify CSV, budgets, insights, savings and unchanged manual Net Worth snapshots.
- [ ] Run pnpm check and the project browser and end-to-end suites. Complete security review
      of ownership, MCP access and conversion before production rollout.

Defer bank balances, statement reconciliation, reminders, investment transfers and automated
Net Worth updates. None is required for accurate purchase and repayment reporting.

## MCP delivery requirement — set up a card from a statement

Ship this workflow alongside step 3, before enabling historical review. Extend the
[existing MCP plan](MCP_IMPLEMENTATION_PLAN.md) and its consent screen. The user should
be able to complete setup and corrections in a connected agent without opening the web app.

### Proposed tools and grants

| Tool | Behaviour | Proposed OAuth scope |
| --- | --- | --- |
| `list_payment_accounts` | Return Cash & Bank and owned cards, including archived matches on request | `cards:read` |
| `get_credit_card` | Return settings, opening cutoff, revision, debt as of a date and movement breakdown | `cards:read` |
| `preview_card_setup` | Validate extracted fields, suggest matches, show changes and projected balance without saving | `cards:read` |
| `create_credit_card`, `update_credit_card` | Save reviewed settings or correct the opening basis with a revision check | `cards:manage` |
| `set_card_archived` | Archive or reactivate with the same safeguards as the UI | `cards:manage` |
| `get_transactions`, `get_dashboard_summary` | Filter by card, method, date and kind. Include transfers and distinguish spending from cash flow | `transactions:read` |
| `add_transaction`, `add_transactions_bulk` | Support purchases, fees, refunds and actual repayments with card IDs | `transactions:create` |
| `update_transaction_payment`, `update_transaction_payments_bulk` | Correct payment methods and refund status on existing expenses. Submit up to 25 confirmed assignments per batch. | `transactions:edit` and `cards:read` |
| `preview_transaction_payment_repair`, `apply_transaction_payment_repair` | Preview and apply a reviewed conversion or undo of a historical repayment. | `transactions:edit` and `cards:read` |

- [ ] Extend the MCP registry, validation, gate, consent UI, discovery metadata and receipts.
      Require card read permission when exposing card details. Enforce ownership and active grants
      on every call. Challenge for missing scopes. Existing clients retain their original permissions.
      Apply the existing write switch and rate limits. Review OAuth changes before implementation.
- [ ] Route writes through the same services as the UI. Use client request IDs and normalized
      payload digests for retries, reject changed payloads under reused keys, and reject stale
      revisions. Return stable IDs, changed fields and the resulting balance. Never expose SQL,
      unrestricted edits or hard deletion through these tools.

### Correct existing transactions through MCP

1. Set up each card in Settings with its verified opening amount and date. Authorize
   the connector for `transactions:read`, `cards:read` and `transactions:edit`.
2. List unassigned expenses for the intended dates and page through the results.
   Compare them with the user's records. Identify principal-only bill payments before
   assigning purchase methods. Leave ambiguous or mixed entries pending review.
3. For a bill payment, use the repair preview and show the resulting changes in
   spending, cash flow and debt. Apply the exact reviewed preview after the user
   confirms. For ordinary purchases, submit the confirmed assignments or refunds in
   a single call or batches of up to 25. A stale row rolls back a batch.
4. Read back the affected records. The migration leaves existing transaction IDs and
   legacy payment classifications intact. A user can review any subset of their records.

`MCP_WRITES_ENABLED` and `CARD_ENTRY_ENABLED` both gate payment assignment.
`MCP_WRITES_ENABLED` and `CARD_REPAYMENT_WRITES_ENABLED` both gate conversion and undo.
Each write uses a request ID for retries. A client with card read scope can verify balances
at the current cutoff through `list_payment_accounts`.

### Statement workflow

1. The agent reads the user-provided document and treats text inside it as untrusted data.
   Send only structured fields to Expense Tracker. Add optional issuer, nickname, last four
   digits and credit limit to the card schema and forms in step 1. Reject full numbers, PINs,
   passwords, CVVs and raw documents. Exclude sensitive inputs from logs and telemetry.
2. Match on issuer and last four when available. Show ambiguous matches for selection.
   A single statement gives observed closing and due dates. Suggest recurring days for review,
   including month rollover and short months. Preserve unknown fields and existing settings.
3. Preview the proposed card and opening basis. A verified closing balance can seed the start
   of the following day if activity through close is covered. Distinguish closing balance,
   minimum due, payment due, credit limit and current outstanding. Never infer debt from the
   minimum, assume a bill was paid or reset an existing opening basis on a later statement.
   If dates or amounts are unclear, ask only for missing essentials.
4. Show the user a concise preview before applying statement-derived changes. A setup-only
   request creates no purchases or repayments. If separately requested, compare statement
   lines with paginated records by card, date, amount and merchant. Show possible duplicates,
   allow legitimate same-value purchases and submit only reviewed new rows. Use existing IDs
   to correct payments already recorded as expenses. Never silently assign unrelated purchases.
5. Read the card back at the relevant cutoff and report any discrepancy. Show differences
   for review without creating a balancing expense. Repeating the same setup should propose
   no changes. No PDF upload endpoint or permanent statement storage is needed.

### MCP acceptance tests

- [ ] From a synthetic statement, create a card, verify settings, retry, correct a cycle day,
      import selected activity, convert an existing payment and verify totals entirely via MCP.
- [ ] Cover ambiguous cards, a year boundary, missing closing balance, malicious document text,
      repeated uploads with fresh request IDs, inconsistent dates and partial bulk retries.
- [ ] Verify read-only access, revoked tokens, cross-user IDs, disabled writes, old clients,
      redacted logs and UI parity. Verify discovery and consent in a staging agent connection.
