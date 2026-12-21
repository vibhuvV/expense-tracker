# Investment contributions and spending

In progress on `phase/10-investment-reporting`. Follow-up to [credit cards](CREDIT_CARD_IMPLEMENTATION_PLAN.md) and [backlog item 8](BACKLOG.md).
Production rollout pending. Focus on recorded transactions and monthly reporting, including MCP.
Defer portfolio tracking, holdings, NAV feeds, return calculations and automatic net worth updates to backlog items 59–60.
Leave manual net worth accounts unchanged.

## Cloud implementation log

- Fetched `0c4454a`. The branch already included the PRD changes and the monthly preview fixture.
- Generated additive migration `0015_investment_reporting` for account opt-in, review state and
  transaction classification. Defaults keep existing reports unchanged. No production migration run.
- Added Settings → Investments. Review groups signed amounts by month, category and currency.
  Confirming applies exclusions and optional budget archives atomically. Stale previews require a refresh.
  Turning reporting off retains classifications and revisions. Restore archived limits separately in Trash.
- Implemented shared calculations, transaction and recurring entry, dashboard, exports and MCP.
  Security review found no high-severity issues. Reclassification now advances
  the transaction timestamp even for same-millisecond edits to protect stale payment checks.

- Migrated both local PostgreSQL databases. Production build passed. Code review identified two fixes.
  The review now includes budgets for saved contributions after category flags change, and category edits
  refresh recurring projections in the health score.
- All historical review and MCP service tests passed against PostgreSQL. The first insights run exposed
  a fixture that tried to archive a category with an active budget. Updated the fixture to remove the limit first.
- Passed 47 MCP schema tests and 75 insights unit tests. Dependency audit reported one moderate
  advisory (GHSA-67mh-4wv8-2f99) in esbuild via drizzle-kit. No high or critical advisories.
- Typecheck and lint passed. The initial full run passed 1,157 tests. Five tests and the large
  insights fixture timed out, leaving four skipped tests and two deadlocks during cleanup.
  Use `SLOW_TEST_HOST=1 pnpm check` to allow more time on a small Cloud host.
- All 191 client tests passed in Chromium, including the saved classification preview on edit.
- Rerun passed with `SLOW_TEST_HOST=1 pnpm check` on Node 26.10.0 and pnpm 12.5.1.
  Typecheck, lint, all 59 unit/server files and all 1,168 tests passed with no skips.
  This includes discovery, OAuth permissions, disabled writes, retries and migration rollback.
- Cloud E2E used system Chromium because the browser CDN returned 403. The first complete run
  passed 14 journeys immediately and three on retry. Three failed. After waiting for sign-in redirects,
  the SIP, dashboard, transactions, card and net worth journeys passed on the first attempt in a
  focused rerun. Authentication passed separately with a longer timeout.
- In total, 19 of 20 journeys passed across runs. The PWA install test reported `in-incognito`.
  Its unchanged assertions passed separately in a temporary non-incognito profile. The full suite
  still needs a single clean run with the pinned browser in CI.
- The first combined pre-push run passed 1,358 tests and hit the default 15-second limit on a
  dashboard refund browser test. Extended the optional slow-host setting to match the standalone
  client run (60 seconds). Default local and CI timeouts remain unchanged.
- No production migration, deployment, ChatGPT refresh or live-account testing performed.
  The historical review loads all matching records for one account to verify a single snapshot.
  Large histories may take longer to display.

## 1. Separate investing from spending

- [x] Amend [PRD](PRD.md) A7 and AC7 before enabling the new reports.
- [x] Preserve existing rows and IDs. Keep the expense category flag as the input for classifying contributions.
  Give users an **Investment** filter and badge across manual, recurring and MCP records.
  Do not overload the credit card repayment transfer type.
- [x] Preview historical changes by month and category before opt-in. Show affected budgets, recurring rules,
  refunds, unknown payment methods and card-funded entries. Let users exclude misclassified rows. Persist
  confirmed classification per transaction with revisions. Later category edits change defaults for future
  entries only. Require review for historical changes. Include recorded contributions in cash flow.
- [x] Centralise the reporting rules in shared query helpers. Apply them in insights, budgets, health score,
  simulator, transaction filters, exports and MCP summaries. Preserve the original CSV kind and add reporting
  classification. Keep investment targets separate from consumption budget limits. Offer to archive old
  investment budgets after review. Do not turn goal allocations into additional contributions.
- [x] Preserve card purchase, refund and repayment calculations. A contribution with an unknown payment
  method keeps cash flow incomplete. Never infer a cash debit for a card payment.

| Event | Income | Spending | Monthly investments | Recorded Cash & Bank |
| --- | ---: | ---: | ---: | ---: |
| Salary | ₹1,00,000 | 0 | 0 | +₹1,00,000 |
| Ordinary bank purchases | 0 | ₹40,000 | 0 | −₹40,000 |
| Monthly SIP | 0 | 0 | ₹25,000 | −₹25,000 |
| One-time investment | 0 | 0 | ₹5,000 | −₹5,000 |

The authoritative sign table has since moved to [Architecture §8, "Reporting
contract"](ARCHITECTURE.md) (FIN-01) — the example above is the original proposal, kept for the
plan's history.

**Acceptance** — Show ₹60,000 net savings, a 60% savings rate and ₹30,000 net cash inflow.
Never add contributions to savings twice. Retain the zero-income guard and currency separation.

## 2. Update the dashboard and transaction views

- [x] Reuse the Monthly investments KPI and link it to the selected month's contributions. Explain that
  savings include investments and recorded cash flow deducts cash contributions. Keep cash flow distinct
  from available account balances. Use the existing recurring engine and count each posted SIP once.
- [x] Include flagged custom categories as well as Investments/SIP. A name alone cannot identify an
  investment. Show classification in the entry preview. Exclude contributions from spending charts,
  expense spikes and budget alerts. Show investment refunds as negative contributions in the refund month.
  Verify edits, trash, restoration and changes across months refresh every dependent view.

## 3. Update MCP in the same release

- [x] Extend shared Zod contracts and the MCP service for `get_transactions`. Return a reporting
  classification with each row. Add an optional filter for spending or contributions. Preserve existing
  kind filters, pagination and older callers. Explain that expense-kind rows can include contributions.
- [x] Update `get_dashboard_summary` to return monthly contributions, consumption expenses, savings,
  savings rate and recorded cash flow with its completeness flag. Reuse the dashboard calculations.
  Include the same figures and month in structured and text output. Never infer portfolio performance.
- [x] Route `add_transaction` and `add_transactions_bulk` through the same category classification as
  the UI. Support existing expense-kind inputs. Return the saved classification. Ask for clarification
  on missing or ambiguous categories. Preserve confirmation, write gates, idempotency and ownership.
- [x] Keep existing transactions:read and transactions:create scopes. Payment edits retain their existing
  separate checks. Do not add scopes or change OAuth. Update tool descriptions, discovery fixtures and
  connector documentation.
- [ ] Refresh the ChatGPT tool list after deployment.
- [ ] Test “How much did I invest last month?”, “Show expenses excluding SIPs” and “Record a ₹5,000 SIP”
  against a test account. Verify single and bulk retries cannot duplicate contributions. Compare ChatGPT
  summaries, paginated results, CSV and UI for the same month and currency.

## 4. Verify and release

- [x] Test the table above before changing aggregation. Cover mixed card and cash purchases, repayments,
  refunds, archived categories, recurring retries, month boundaries and historical opt-in. Verify
  two-user isolation, missing scopes and disabled writes. Require security review for MCP changes.
- [ ] Ship additive migrations and per-user rollout. Preview before applying. Enable UI and MCP together.
  Rollback restores prior reporting without deleting transactions or revisions. Run pnpm check, client
  tests, E2E, build and audit before release. Verify the deployed connector with read-only prompts.
