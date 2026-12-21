# Add transactions from ChatGPT

A linked user can say “Add ₹450 for groceries yesterday” and get a receipt for one saved entry. The entry appears in Transactions with its usual tags and edit history. Users correct mistakes or move entries to Trash in Expense Tracker.

Version one supports one INR expense or income per call through a private or workspace ChatGPT connection. Three tools ship in this release: `add_transaction` (write, `readOnlyHint: false`, scope `transactions:create`) and two read-only tools, `get_transactions` and `get_dashboard_summary` (`readOnlyHint: true`, scope `transactions:read`), each enforced per tool with OAuth step-up challenges. Keep edits, deletion, recurring rules, bulk imports and public directory submission outside this release. (Owner decision 2026-12-16: read tools added to the original add-only scope.)

## Delivery order

| Step | Owner | Effort | Completion check |
| --- | --- | --- | --- |
| 1. Verify access and build the MCP endpoint | ARCH + BE | 0.5–1 day | ChatGPT discovers the tool on a test deployment |
| 2. Link an account and enforce permissions | BE + FE | 1.5–2.5 days | A user can grant, renew and revoke access |
| 3. Save a transaction safely | BE | 1–1.5 days | A retried call creates one entry and one creation revision |
| 4. Verify, document and release | TE + SEC + CR + DOCS | 1–2 days | Two-account tests and a real ChatGPT write pass, FAQ is available |

The estimate assumes an eligible workspace and an existing HTTPS deployment. Allow separate calendar time for approvals. Follow the [project workflow](IMPLEMENTATION_PLAN.md) and obtain owner approval for new packages and authentication changes before implementing them.

**Status (2026-12-16):** implementation and automated coverage landed through `phase/10-mcp-plan`
(architect, security and code review passed after the fixes in 3188f99).
[ADR-0017](DECISIONS/0017-external-mcp-surface.md) records the surface, including both discovery URLs.
Step 4 tracks the live ChatGPT checks and pilot rollout.

## Deviations

- Tool-level `securitySchemes` (ChatGPT tool-level OAuth linking) is NOT available in MCP SDK 2.5.0.
  Delivered instead: route-level scope enforcement with RFC 6750 `insufficient_scope` step-up
  challenges per tool (`src/routes/mcp.ts` + `gate.insufficientScopeChallenge`); a `requireScopes()`-style
  tool option is a candidate for a later slice ([ADR-0017](DECISIONS/0017-external-mcp-surface.md)).
- The step-1 workspace access check and step-3's "verify ChatGPT preserves the retry key" are folded
  into step 4's live pass — no eligible ChatGPT workspace has been exercised yet.

## 1. Verify access and define the tool

- [ ] Check that the intended ChatGPT web account can add a custom MCP server and use write tools. Record the workspace role, supported registration method and callback URL. Confirm compatibility with the pinned Better Auth version before selecting exact package versions. See [MCP research](MCP_RESEARCH.md).
- [x] Add a thin TanStack Start route at `src/routes/mcp.ts` serving Streamable HTTP at `/mcp` using the official TypeScript SDK. Keep request handling stateless across Vercel instances. Register `add_transaction` with `readOnlyHint: false` (scope `transactions:create`) and the read tools with `readOnlyHint: true` (scope `transactions:read`); enforce the scope per tool in the handler and throw an insufficient-scope challenge for step-up. Allow discovery without exposing account data. Reject calls until authorization and saving are ready.
- [x] Define a strict Zod contract in `src/features/mcp/schema.ts`. Reject unknown fields including user IDs. The HTTP suite covers discovery and validation.

| Input | Rule |
| --- | --- |
| `kind` | Required, `expense` or `income` |
| `amount` | Required INR decimal string such as `"450.50"`. Pass it unchanged to the transaction service |
| `category` | Required category name belonging to the linked account |
| `date` | ISO calendar day, `today` or `yesterday`. Default to `today` |
| `notes`, `tags` | Optional, reuse the existing transaction limits |
| `requestId` | UUID per intended entry. Reuse for retries and generate a fresh value for a second purchase |

Describe the defaults in the tool instructions. Ask for missing or ambiguous information before calling. Return a minimal receipt containing the saved ID, kind, formatted amount, category and resolved date. Only report success after commit.

## 2. Authenticate the user and authorize each call

- [x] Extend [Better Auth](../src/server/auth.ts) with its MCP OAuth provider and required signing configuration. Generate the Drizzle migration, inspect constraints and test against a database containing existing users. Keep secrets in validated environment variables. Serve authorization-server metadata under `/api/auth` and protected-resource metadata at both origin-root URLs. The HTTP suite checks that the advertised challenge URL serves the same resource and issuer.
- [ ] Register ChatGPT with the exact callback from setup during the live workspace pass.
- [x] Use authorization code with PKCE S256. Preserve the signed authorization request through existing login. Show the account, requesting client, each requested permission described in plain language (adding entries; reading transactions and dashboard summaries) and category matching behavior on an accessible Allow/Deny page. Denial ends the flow without granting access.
- [x] Issue short-lived access tokens restricted to this MCP resource. Request offline access only for ongoing connections and rotate refresh tokens. On every call verify signature, issuer, audience, expiry, active grant and scope. Resolve the verified subject to the existing user and construct `Scope { userId }` server-side. Reject cookie-only requests. Return a 401 OAuth challenge for missing or invalid credentials and 403 for insufficient scope. Include the MCP linking challenge described in the research note.
- [x] Add a session-protected **Settings → Integrations → ChatGPT** panel showing connection status and a Disconnect action. Revoke the grant and refresh tokens. Check revocation on every write so an outstanding access token stops working immediately.
- [x] Preserve browser CSRF checks, validate supplied origins, rate-limit calls, set `Cache-Control: no-store` and log only user ID, action and server request ID. Exclude tool payloads and credentials from error logs.

## 3. Resolve the entry and prevent duplicate writes

- [x] In the MCP service, load the linked user's timezone. Resolve relative dates with `todayIn` and `addDays` from [dates.ts](../src/lib/dates.ts). Match a trimmed, case-insensitive name among the user's active categories of the requested kind via [listCategories](../src/features/categories/server/service.ts). For zero or multiple matches, ask for an exact active category and save nothing.
- [x] Map the match to `categoryId`. Reuse [createTransaction](../src/features/transactions/server/service.ts) for Zod validation, `parseAmount`, ownership, tags and revision creation. Keep the existing browser entry point working. Use `formatMoney` and the user's date format for the receipt.
- [x] Add a scoped request table with a unique constraint on user ID and request ID, a digest of the original validated arguments and a minimal saved result. Check for a replay before resolving relative dates or categories. Within the same database transaction, claim the key, write the entry and revision, and store the result. Extract the existing transaction write into a shared function accepting the database transaction. Keep SQL in repositories.
- [x] Concurrent retries must return the original result. Reject reuse with changed arguments. Roll back the claim on failure. Test retries across midnight and after a lost response. Equal amounts and dates alone cannot identify a retry.
- [ ] During the step-4 live pass, verify ChatGPT preserves the key on retry. If it generates fresh keys, use a server-issued draft ID before enabling writes.
- [x] The read tools reuse the existing read paths with no idempotency layer (reads are safe to repeat): `get_transactions` resolves an optional category name with the same matching rule, then runs the list service's filters and cursor paging; `get_dashboard_summary` assembles the same aggregates the dashboard route renders for an optional month, resolved in the user's timezone. A `transactions:read` scope never satisfies the write tool and vice versa. A revoked grant blocks reads and writes alike at the route boundary.

## 4. Verify, document and release

- [x] **Unit and server tests** cover decimal precision, invalid inputs, timezone boundaries, archived and wrong-kind categories, concurrent retries and rollback. With two users, verify isolation of categories, entries, request IDs and grants. Test expired, revoked, wrong-audience and insufficient-scope tokens. Cover the read tools' filters, category-name matching and cursor paging, and that a read-only token calling `add_transaction` receives the insufficient-scope challenge.
- [ ] **Browser and integration tests** cover login, denial, consent, renewal and disconnect. In a test workspace add an expense and income, inspect the saved rows through Transactions, retry one call, then disconnect and verify a subsequent write fails. Record observed confirmation behavior. ChatGPT prompts can vary by permissions and context.
- [x] **FAQ** under Settings → Integrations explains eligibility, copying the endpoint into ChatGPT Plugins → Add custom MCP server, selecting OAuth, signing in, reviewing permissions and invoking the plugin with @. Include examples for income and expenses, data shared in chat, date defaults, category errors, reconnecting, checking an uncertain save before retrying, correcting entries and revoking access.
- [x] Run `pnpm check`, `pnpm test` and `pnpm test:e2e`. Complete code and security review. Update [architecture](ARCHITECTURE.md) and [deployment instructions](VERCEL.md) for the new boundary, migrations and configuration.
- [ ] Deploy with writes disabled, verify discovery and account linking, then enable for a pilot account. Expand after the live write and isolation checks pass. To roll back, disable the endpoint and new grants, revoke affected connections and preserve existing transactions and revisions.

## Investment reporting

Both read tools use `transactions:read`. Both create tools use `transactions:create`.
The payment permissions, write gate and confirmation flow are unchanged.

- For “How much did I invest last month?”, request `get_dashboard_summary` for the previous
  calendar month in the account timezone. Report `investments` by currency. Refunds reduce
  contributions in the month received. These figures say nothing about portfolio returns.
  Check `investmentReporting` before interpreting the totals. When enabled, `expenses`
  excludes contributions and `net` is savings including investments. `savingsRate` is a
  fraction or null for zero income. Each recorded `cashFlow` total has a `complete` flag.
- For “Show expenses excluding SIPs”, use `get_transactions` with
  `{"kind":"expense","reportingClassification":"spending"}` after opt-in. Use
  `"investment"` for contributions. Keep the same filters while paging with `nextCursor`.
  Omitting the classification returns both types of expense. Compare the same period and
  currency in the dashboard, CSV and transaction list.
- For “Record a ₹5,000 SIP”, confirm the exact active investment category with the user.
  Use `add_transaction` with `kind` set to `expense`, `amount` set to `"5000"` and a unique
  UUID `requestId`. Do the same for each item in `add_transactions_bulk`. The receipt
  returns the saved classification. Reuse each original ID and arguments on retry.
  If the category is ambiguous or missing, ask the user before writing.

### Reporting contract additions (FIN-01, 2026-12-21)

Two additive read fields, both defined by the [Architecture §8 reporting contract](ARCHITECTURE.md)
and pinned by `tests/server/reporting-contract.server.test.ts`:

- `get_dashboard_summary` returns `incomeAfterSpendingAndInvestments` per currency: net savings
  minus contributions — the money left after consumption and this month's contributions, before
  goals and upcoming bills; never an account balance. Empty before opt-in (the figure does not
  exist while contributions sit inside `expenses`); present after opt-in. The text summary gains
  one line for it, and the tool description carries the definition.
- Each `get_transactions` row gains `signedAmountMinor`: negative for a refund, otherwise the
  stored amount. `amountMinor` and `isRefund` stay. Sum `signedAmountMinor` over `spending` rows
  to reconcile a paginated list against `expenses` without knowing the refund rule.

After deployment, refresh the ChatGPT tool list. Verify the two read prompts against a
test account, checking the same month on the dashboard. Exercise write retries only on a
write-enabled test instance.

### Budget status additions (FIN-02, 2026-12-21)

Additive read fields on `get_dashboard_summary`, defined by the
[Architecture §8 budget paragraph](ARCHITECTURE.md#8-read-models-dashboard-insights-calendar-health-score)
and held to the roadmap's December by `tests/server/budget-at-limit.server.test.ts`:

- Each `budgets` row: `status` gains `at_limit` — exactly 100 % used, paid to the limit, not an
  overrun (`ok`, `warning` and `over` are unchanged; `over` now means above the limit). The row also
  carries `reason`, the same plain-language text the budgets page shows, and `categoryIsFixed`. A
  fixed commitment at its limit reads "Paid in full" and raises no insight card.
- `budgetCoverage`: per currency, `budgetedMinor`, `unbudgetedMinor` and `coveredPercent` — how much
  of the month's spending has a budget. A currency is absent when its spending cannot be totalled
  safely; `coveredPercent` is null when no meaningful share exists (nothing spent, or a net-refund
  month).
- The text summary appends each budget's reason to its line and prints one coverage line per
  currency that has a share. The tool description names the four statuses.

After deployment, refresh the ChatGPT tool list again. Ask for one month with a budget paid exactly
to its limit and confirm the summary says `at_limit`, not `over`.
