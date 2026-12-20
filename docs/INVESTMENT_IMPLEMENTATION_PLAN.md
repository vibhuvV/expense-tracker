# Investment contributions and spending

Proposed follow-up to [credit cards](CREDIT_CARD_IMPLEMENTATION_PLAN.md) and [backlog item 8](BACKLOG.md).
No production behaviour changes yet. Focus on recorded transactions and monthly reporting, including MCP.
Defer portfolio tracking, holdings, NAV feeds, return calculations and automatic net worth updates to backlog items 59–60.
Leave manual net worth accounts unchanged.

## 1. Separate investing from spending

- [x] Amend [PRD](PRD.md) A7 and AC7 before enabling the new reports.
- [ ] Preserve existing rows and IDs. Keep the expense category flag as the input for classifying contributions.
  Give users an **Investment** filter and badge across manual, recurring and MCP records.
  Do not overload the credit card repayment transfer type.
- [ ] Preview historical changes by month and category before opt-in. Show affected budgets, recurring rules,
  refunds, unknown payment methods and card-funded entries. Let users exclude misclassified rows. Persist
  confirmed classification per transaction with revisions. Later category edits change defaults for future
  entries only. Require review for historical changes. Include recorded contributions in cash flow.
- [ ] Centralise the reporting rules in shared query helpers. Apply them in insights, budgets, health score,
  simulator, transaction filters, exports and MCP summaries. Preserve the original CSV kind and add reporting
  classification. Keep investment targets separate from consumption budget limits. Offer to archive old
  investment budgets after review. Do not turn goal allocations into additional contributions.
- [ ] Preserve card purchase, refund and repayment calculations. A contribution with an unknown payment
  method keeps cash flow incomplete. Never infer a cash debit for a card payment.

| Event | Income | Spending | Monthly investments | Recorded Cash & Bank |
| --- | ---: | ---: | ---: | ---: |
| Salary | ₹1,00,000 | 0 | 0 | +₹1,00,000 |
| Ordinary bank purchases | 0 | ₹40,000 | 0 | −₹40,000 |
| Monthly SIP | 0 | 0 | ₹25,000 | −₹25,000 |
| One-time investment | 0 | 0 | ₹5,000 | −₹5,000 |

**Acceptance** — Show ₹60,000 net savings, a 60% savings rate and ₹30,000 net cash inflow.
Never add contributions to savings twice. Retain the zero-income guard and currency separation.

## 2. Update the dashboard and transaction views

- [ ] Reuse the Monthly investments KPI and link it to the selected month's contributions. Explain that
  savings include investments and recorded cash flow deducts cash contributions. Keep cash flow distinct
  from available account balances. Use the existing recurring engine and count each posted SIP once.
- [ ] Include flagged custom categories as well as Investments/SIP. A name alone cannot identify an
  investment. Show classification in the entry preview. Exclude contributions from spending charts,
  expense spikes and budget alerts. Show investment refunds as negative contributions in the refund month.
  Verify edits, trash, restoration and changes across months refresh every dependent view.

## 3. Update MCP in the same release

- [ ] Extend shared Zod contracts and the MCP service for `get_transactions`. Return a reporting
  classification with each row. Add an optional filter for spending or contributions. Preserve existing
  kind filters, pagination and older callers. Explain that expense-kind rows can include contributions.
- [ ] Update `get_dashboard_summary` to return monthly contributions, consumption expenses, savings,
  savings rate and recorded cash flow with its completeness flag. Reuse the dashboard calculations.
  Include the same figures and month in structured and text output. Never infer portfolio performance.
- [ ] Route `add_transaction` and `add_transactions_bulk` through the same category classification as
  the UI. Support existing expense-kind inputs. Return the saved classification. Ask for clarification
  on missing or ambiguous categories. Preserve confirmation, write gates, idempotency and ownership.
- [ ] Keep existing transactions:read and transactions:create scopes. Payment edits retain their existing
  separate checks. Do not add scopes or change OAuth. Update tool descriptions, discovery fixtures and
  connector documentation. Refresh the ChatGPT tool list after deployment.
- [ ] Test “How much did I invest last month?”, “Show expenses excluding SIPs” and “Record a ₹5,000 SIP”
  against a test account. Verify single and bulk retries cannot duplicate contributions. Compare ChatGPT
  summaries, paginated results, CSV and UI for the same month and currency.

## 4. Verify and release

- [ ] Test the table above before changing aggregation. Cover mixed card and cash purchases, repayments,
  refunds, archived categories, recurring retries, month boundaries and historical opt-in. Verify
  two-user isolation, missing scopes and disabled writes. Require security review for MCP changes.
- [ ] Ship additive migrations and per-user rollout. Preview before applying. Enable UI and MCP together.
  Rollback restores prior reporting without deleting transactions or revisions. Run pnpm check, client
  tests, E2E, build and audit before release. Verify the deployed connector with read-only prompts.
