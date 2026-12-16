# Add transactions from ChatGPT

**Proposed · 4–7 engineering days · one developer · security review required**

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

## 1. Verify access and define the tool

- [ ] Check that the intended ChatGPT web account can add a custom MCP server and use write tools. Record the workspace role, supported registration method and callback URL. Confirm compatibility with the pinned Better Auth version before selecting exact package versions. See [MCP research](MCP_RESEARCH.md).
- [ ] Add a thin TanStack Start route at `src/routes/mcp.ts` serving Streamable HTTP at `/mcp` using the official TypeScript SDK. Keep request handling stateless across Vercel instances. Register `add_transaction` with `readOnlyHint: false` (scope `transactions:create`) and the read tools with `readOnlyHint: true` (scope `transactions:read`); enforce the scope per tool in the handler and throw an insufficient-scope challenge for step-up. Allow discovery without exposing account data. Reject calls until authorization and saving are ready.
- [ ] Define a strict Zod contract in `src/features/mcp/schema.ts`. Reject unknown fields including user IDs. Exercise discovery and validation with MCP Inspector and the deployed endpoint.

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

- [ ] Extend [Better Auth](../src/server/auth.ts) with its MCP OAuth provider and required signing configuration. Generate the Drizzle migration, inspect constraints and test against a database containing existing users. Keep secrets in validated environment variables. Publish authorization server and protected resource discovery metadata for the canonical HTTPS endpoint.
- [ ] Register ChatGPT with the exact callback from setup. Use authorization code with PKCE S256. Preserve the signed authorization request through existing login. Show the account, requesting client, each requested permission described in plain language (adding entries; reading transactions and dashboard summaries) and category matching behavior on an accessible Allow/Deny page. Denial ends the flow without granting access.
- [ ] Issue short-lived access tokens restricted to this MCP resource. Request offline access only for ongoing connections and rotate refresh tokens. On every call verify signature, issuer, audience, expiry, active grant and scope. Resolve the verified subject to the existing user and construct `Scope { userId }` server-side. Reject cookie-only requests. Return a 401 OAuth challenge for missing or invalid credentials and 403 for insufficient scope. Include the MCP linking challenge described in the research note.
- [ ] Add a session-protected **Settings → Integrations → ChatGPT** panel showing connection status and a Disconnect action. Revoke the grant and refresh tokens. Check revocation on every write so an outstanding access token stops working immediately.
- [ ] Preserve browser CSRF checks, validate supplied origins, rate-limit calls, set `Cache-Control: no-store` and log only user ID, action and server request ID. Exclude tool payloads and credentials from error logs.

## 3. Resolve the entry and prevent duplicate writes

- [ ] In the MCP service, load the linked user's timezone. Resolve relative dates with `todayIn` and `addDays` from [dates.ts](../src/lib/dates.ts). Match a trimmed, case-insensitive name among the user's active categories of the requested kind via [listCategories](../src/features/categories/server/service.ts). For zero or multiple matches, ask for an exact active category and save nothing.
- [ ] Map the match to `categoryId`. Reuse [createTransaction](../src/features/transactions/server/service.ts) for Zod validation, `parseAmount`, ownership, tags and revision creation. Keep the existing browser entry point working. Use `formatMoney` and the user's date format for the receipt.
- [ ] Add a scoped request table with a unique constraint on user ID and request ID, a digest of the original validated arguments and a minimal saved result. Check for a replay before resolving relative dates or categories. Within the same database transaction, claim the key, write the entry and revision, and store the result. Extract the existing transaction write into a shared function accepting the database transaction. Keep SQL in repositories.
- [ ] Concurrent retries must return the original result. Reject reuse with changed arguments. Roll back the claim on failure. Test retries across midnight and after a lost response. Verify ChatGPT preserves the key on retry. If it generates fresh keys, use a server-issued draft ID before enabling writes. Equal amounts and dates alone cannot identify a retry.
- [ ] The read tools reuse the existing read paths with no idempotency layer (reads are safe to repeat): `get_transactions` resolves an optional category name with the same matching rule, then runs the list service's filters and cursor paging; `get_dashboard_summary` assembles the same aggregates the dashboard route renders for an optional month, resolved in the user's timezone. A `transactions:read` scope never satisfies the write tool and vice versa. A revoked grant blocks reads and writes alike at the route boundary.

## 4. Verify, document and release

- [ ] **Unit and server tests** cover decimal precision, invalid inputs, timezone boundaries, archived and wrong-kind categories, concurrent retries and rollback. With two users, verify isolation of categories, entries, request IDs and grants. Test expired, revoked, wrong-audience and insufficient-scope tokens. Cover the read tools' filters, category-name matching and cursor paging, and that a read-only token calling `add_transaction` receives the insufficient-scope challenge.
- [ ] **Browser and integration tests** cover login, denial, consent, renewal and disconnect. In a test workspace add an expense and income, inspect the saved rows through Transactions, retry one call, then disconnect and verify a subsequent write fails. Record observed confirmation behavior. ChatGPT prompts can vary by permissions and context.
- [ ] **FAQ** under Settings → Integrations explains eligibility, copying the endpoint into ChatGPT Plugins → Add custom MCP server, selecting OAuth, signing in, reviewing permissions and invoking the plugin with @. Include examples for income and expenses, data shared in chat, date defaults, category errors, reconnecting, checking an uncertain save before retrying, correcting entries and revoking access.
- [ ] Run `pnpm check`, `pnpm test` and `pnpm test:e2e`. Complete code and security review. Update [architecture](ARCHITECTURE.md) and [deployment instructions](VERCEL.md) for the new boundary, migrations and configuration.
- [ ] Deploy with writes disabled, verify discovery and account linking, then enable for a pilot account. Expand after the live write and isolation checks pass. To roll back, disable the endpoint and new grants, revoke affected connections and preserve existing transactions and revisions.
