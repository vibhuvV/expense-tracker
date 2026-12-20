# Credit card implementation handoff

The [implementation plan](CREDIT_CARD_IMPLEMENTATION_PLAN.md) tracks the remaining
release criteria. Work is on `phase/1-credit-card-contracts`. The original contracts
and payment-card table are in `f8040f4`. The reviewed historical repair workflow is in
`d3eeb44`. Nothing has been pushed or deployed.

## Local implementation

- Migrations `0013` and `0014` add transfers and payment fields. The migration runner
  commits each file with its ledger row and serializes concurrent runs for the same
  ledger. The PostgreSQL rehearsal covers an empty schema, a populated schema upgraded
  from `0012`, and retry after a failed file. Legacy expenses retain unknown payment
  methods, IDs, revisions and spending totals.
- Settings shows card balances as of the user's current day, including unbilled
  activity. Transactions supports card purchases, refunds and repayments. Recurring
  expenses retain their card through posting and retries. Archive checks debt, credit,
  active recurring rules and future-dated card activity.
- The dashboard separates recorded Cash & Bank flow from spending and links to
  unassigned expenses. History, Trash and CSV show repayment direction. Existing MCP
  read tools show cash flow and support kind and payment-method filters, while card
  names and IDs stay outside their authorization and name search.
- `CARD_ENTRY_ENABLED` gates browser setup, entry and payment assignment.
  `CARD_REPAYMENT_WRITES_ENABLED` gates the repair CLI independently. Both default
  to false. Existing card history and reports stay readable with entry disabled.

## Verification

- `pnpm check` passed type checking, lint and all 1,152 unit and PostgreSQL tests.
- `pnpm exec drizzle-kit check` passed.
- The Chromium component suite passed all 185 tests. It covers hidden controls with
  card entry disabled, repayment entry, cash-flow review, signed refund charts and
  the new MCP consent descriptions.
- All 19 Playwright journeys passed, including the purchase, partial repayment and
  refund flow and its spending, cash-flow and debt totals.
- The isolated repair suite passed all 10 tests, including concurrent apply retries
  and the reviewed undo conflict when an original category has been removed.
- Security and architecture reviewers approved the reviewed local changes.

## Remaining work

1. The branch adds MCP card discovery, single and bulk payment assignment, and
   reviewed conversion and undo with separate `cards:read` and `transactions:edit`
   grants. Reconnect or step up the linked client after deployment.
   Statement preview, card management, and card-aware creation remain open.
2. Verify the full statement workflow and old-grant compatibility in staging.
   Verify storage and readers before enabling entry. Review selected historical rows
   after card setup and compare balances to the issuer at the same cutoff.
3. Keep production historical repair disabled until a reviewed batch and backup
   are ready. Follow the [repair guide](CARD_PAYMENT_REPAIR.md) for preview and undo.
