# Backlog

Ideas that are worth keeping but are **not** in iteration 1. Nothing here gets built without first being added to
`docs/IMPLEMENTATION_PLAN.md` and approved. Add new ideas here instead of expanding the current phase.

## Current MVP trial

Try **Repeat recent** (#46) during everyday use. Quick-add remembers the last saved category per type in this tab.
Use Today or Yesterday for the date, and Undo within eight seconds to move a new entry to Trash.
Transactions shows all recorded spending for today and the past seven days independently of the list filters.
In Add transaction, choose a recent manual entry, adjust the amount and save.
After a week, check whether these shortcuts cover frequent purchases and what still takes too much typing.
Keep the larger ledger proposal parked until daily use reveals a need for it.

## Future product direction — one ledger across accounts

**Reduce typing and show how each transaction changes wealth.** Start with INR and let people add accounts gradually.
The first useful outcome is a user importing activity for two bank accounts and a card, resolving only exceptions,
and seeing balances that agree with statements. This sequence is for consideration after the MVP trial.
It requires a new plan and decisions on PRD AC10.2–4, AC11.3, recurring posting and investment spending (#8).
Iteration 1 stays unchanged.

### Build order and acceptance checks

1. **Account ledger and statement import (#1, #2, #54).** Start with one supported bank CSV format and a second account for transfers.
   Set a dated opening balance per account. If starting from today's closing balance, earlier history can inform reports but cannot change that balance again.
   Preserve existing snapshots as checkpoints. Ask users to map historical transactions before counting them. Never silently change past totals.
   Require balanced entries per currency. Corrections and reversals must update dependent balances and retain an audit trail.
2. **Daily capture (#55–57).** Pilot Android alerts alongside statement imports. Test against a month of consented, locally processed or synthetic records.
   Count missed events, false matches, duplicate postings, manual corrections per 100 transactions and time to reconcile.
   Gate unattended posting on demonstrated reliability. Keep quick-add for cash and share or paste for individual alerts.
3. **Loans (#58).** Verify a lender schedule, a rate reset and a part-payment against known fixtures.
   The scheduled EMI, debit alert and bank row must settle one installment. A missed payment stays due.
4. **Investments (#59–60).** Import the same holdings report twice and then a later report after a sale.
   Units must agree with the latest confirmed statement. Price changes affect wealth without creating cash income.
5. **Decision tools (#48, #61–62).** Show cash available, savings, debt and valuation changes separately.
   Validate explanations against ledger entries before considering conversational access.

### What one event changes

| Confirmed event | Account effects | Reporting |
| --- | --- | --- |
| Salary received | Bank increases | Income once |
| Transfer to another owned account or cash withdrawal | One asset falls, another rises | No income or spending. Separate any fee. |
| Card purchase then card payment | Purchase increases debt. Payment reduces bank and debt. | Expense at purchase only |
| ₹20,000 EMI with ₹6,000 interest | Bank falls ₹20,000 and principal owed falls ₹14,000 | Cash outflow ₹20,000. Interest expense ₹6,000 assuming no prior accrual. |
| SIP purchase | Cash becomes investment units, possibly via a pending settlement | Contribution, separate from consumption. Match the bank debit to the allotment. |
| Money earmarked for a goal | Reserve reduces available cash. Only an actual transfer moves funds. | No new asset or expense |

### How daily capture earns trust

Treat each incoming record as evidence. Prefer stable source IDs and use account, direction, amount, reference and date to suggest matches.
Two identical purchases can be real. Never merge on amount and date alone. Link pending, posted, failed and reversed events.
Match both sides of transfers and existing manual or recurring entries. Reimporting must be idempotent.
Undoing a batch must preserve independently confirmed entries. Show a per-account last sync, last reconciled date and unexplained difference.
A missing alert is unknown activity. Never force a balance to match with a fabricated expense.

- **Android.** A short-lived, single-use QR opens a [verified app link](https://developer.android.com/training/app-links/troubleshoot).
  Confirm both devices and allow revocation. The QR grants no inbox access. [Google Play](https://support.google.com/googleplay/android-developer/answer/10208820)
  lists SMS money management as a possible exception requiring declaration and review. Request explicit consent for selected sources and history range.
  Parse on-device, exclude OTPs and unrelated messages, and send only necessary structured fields. Never log message contents.
- **iPhone and web.** Offer statement upload and deliberate sharing of selected text. [Apple's filtering extension](https://developer.apple.com/documentation/identitylookup/sms-and-mms-message-filtering)
  covers unknown senders and cannot serve as a historical inbox reader. Treat email as optional partial coverage.
- **India Account Aggregator.** Investigate eligibility with a regulated Financial Information User under the
  [AA framework](https://sahamati.org.in/wp-content/uploads/2024/02/Sahamati_-AA-Community-Code-of-Conduct_v1.2.pdf).
  Confirm permitted purpose, consent, revocation, retention, institution coverage and [fetch frequency](https://sahamati.org.in/wp-content/uploads/2026/04/FairUseExplained_PFM_WM_Templates_webinar_presentation.pdf)
  before promising daily refresh. Never request banking credentials.

## Earlier product experiments

**Start with people who track spending manually on a phone and want to avoid surprises before payday.**
This is a proposed audience to test. The [PRD](PRD.md#3-users) currently describes one owner.
The biggest unknown is whether people will keep their records current enough to trust the answers.

| Order | User question | Smallest useful change | How to test it |
| --- | --- | --- | --- |
| 1 | Can I keep up with daily spending? | Pair guided first use (#45) with faster repeat entry (#46). Start with one purchase and one upcoming bill. | Watch five people use a phone with sample data. Aim for four to finish unaided and a median repeat entry under five seconds, matching the PRD. |
| 2 | Did I miss anything this week? | Build a short weekly review (#47) around existing transactions, budgets and bills. Link each finding to the relevant record. | Run a two-week diary study. Check whether people return in week two without prompting and can name a correction or decision the review helped them make. |
| 3 | What can I spend before my next income arrives? | Prototype a cash estimate (#48) using a balance the user confirms. | Give participants a scenario with rent already paid, an upcoming EMI and a delayed salary. Check that they can explain the estimate and spot missing information. |
| Conditional | How do I catch up after missing a week? | If participants abandon entry because of backlogs, move CSV import (#2) ahead of the cash estimate. | Import the same sample statement twice, including a manually entered expense and two legitimate identical purchases. Verify the final ledger with the participant. |

**Measure usefulness** by how many participants complete a second weekly review and identify a decision it helped them make.
Record task outcomes and timing with consent. Leave financial details out of study notes and logs.
These are proposed experiments, not observed results. Use sample data until privacy work (#20) and release gates (#26, #37 and Phase 9) are addressed.

**Keep optional work separate.** Prioritize corrections to automatically posted bills (#5) if people repeatedly find incorrect entries.
Annual budgets and rollover (#10) are delivered by BUD-01. Defer dashboard customization (#50) until people can identify information they repeatedly struggle to find.

## Idea register

| # | Idea | Why it is deferred | Depends on |
| --- | --- | --- | --- |
| 1 | Link transactions to net-worth accounts and derive balances | Iteration 1 uses manual snapshots | Phase 7 data model |
| 2 | CSV import with column mapping, a preview, duplicate review and undo by batch, then bank integrations | Test file import separately from bank connectivity. Reimporting a file should flag likely matches without discarding legitimate repeat purchases. | #1 for account mapping |
| 3 | Multi-currency: FX-rates table, per-currency minor units, conversion in read models | Schema is ready (`amount_minor` + `currency`); UI is INR only | — |
| 4 | Shared and household accounts (membership, owner set in `Scope`) | Single user in iteration 1 | — |
| 5 | Review queue for generated bills (confirm, edit or skip before posting) | Spec requires automatic posting; needs a `skipped` status on the ledger | Phase 4 |
| 6 | "Backfill from date" action for recurring rules | Automatic backfill is deliberately off (assumption A5) | Phase 4 |
| 7 | Per-rule month-end policy (clamp versus skip) and "every N" interval | Clamp covers the known cases; interval needs UI and tests | Phase 4 |
| 8 | Treat investment categories as savings (toggle for savings rate and health score) | Spec counts them as spending (assumption A7) | Phase 5 |
| 9 | Bill reminders by email or push, from the upcoming projection | No notifications in iteration 1 | Phases 4 and 9 |
| 10 | ~~Yearly budgets and budget rollover~~ **Retired by BUD-01** (`phase/13-budget-periods`): a budget has a period kind — monthly (default), rollover or annual — with the allowance derived on read (ADR-0019; PRD AC8.7–AC8.10). Negative carry-forward, a custom year start and manual allowance adjustments stay deferred ([P0 plans](P0_IMPLEMENTATION_PLANS.md) §6) | Monthly stays the default; existing budgets are unchanged until their owner opts in | Retired by BUD-01 |
| 11 | PostgreSQL row-level security as defence in depth | Application-layer ownership is enforced and tested; RLS can be added without changing queries | — |
| 12 | Upgrades: Drizzle v1 when it becomes `latest`; TypeScript 7 when typescript-eslint supports it; an automated update bot afterwards | Pinned on purpose (ADR-0012) | — |
| 13 | Production email provider and sending domain (with its own ADR) | Chosen at deployment | Phase 9 |
| 14 | `pg_trgm` index for note search | Plain `ilike` is enough for thousands of rows | Phase 9 measurements |
| 15 | Session management UI (list and revoke sessions) — sign-out-everywhere itself shipped in Phase 8 (Settings) | Sign-out-everywhere covers the main need; the session list remains deferred | when wanted |
| 16 | Attachments, receipts and OCR | Out of scope | 2 |
| 17 | Offline quick-add | Installation is supported. Viewing and recording transactions still require a connection. | [Install Expense Tracker](../README.md#install-expense-tracker) |
| 18 | Automatic purge of trash after N days | Trash is manual in iteration 1 | Phase 3 |
| 19 | Compromised-password check on sign-up (Better Auth "Have I Been Pwned" plugin) | External service | — |
| 20 | Full account export (JSON) and account deletion | Privacy hygiene before sharing the app with anyone else | — |
| 21 | `@tanstack/zod-adapter` declares peer zod ^3 while we pin zod 4 (ADR-0010): verify the adapter under zod 4, or move forms to TanStack Form's native Standard Schema support and drop the adapter | Peer warning today; forms arrive in Phase 3 | Phase 2/3 |
| 22 | Deliberate upgrades of nitro (beta pin from the official template) and vite minors | Template pins kept at scaffold time; upgrades need their own verification | — |
| 23 | The Phase 0/1 server-function fixture was absent from the production registry because nothing in the client build referenced it. Phase 2 replaced it with the browser-used create-category function. Production-preview tests exercise its CSRF rejection and its unauthenticated 401. Function middleware and handlers throw mapped JSON Responses to preserve the HTTP status. | No dependency change needed | Resolved in Phase 2 |
| 24 | ~~`createServerFn` is transformed only when called as a literal chain, so wrapper factories cannot wrap it~~ **Resolved by decision in task 1.1**: `features/*/server/functions.ts` write literal chains and attach the shared `sessionMiddleware`; `src/server/server-fn.ts` exports `sessionMiddleware` (401 + scope + freshness + no-store) and a `runProtected(requestId, fn)` helper called inside handler bodies. Verified: the compiler throws unless `createServerFn` is assigned to a simple identifier (`handleCreateServerFn.js:115-120`); middleware `.server()` is stripped client-side, so no handler code leaks | Implementation lands in tasks 1.2 and 1.5 (Phase 0 `publicFn`/`protectedFn` stubs removed); pattern documented in Architecture §7 and ADR-0004/0009 | Phase 1.2/1.5 |
| 25 | ~~`tests/helpers/db.ts` lacks the INT8→number parser~~ **Required by the ADR-0013 amendment, task 1.7, not deferred**: because server tests mock `src/db/client.ts`, its parser never loads — `tests/helpers/db.ts` must install the same INT8→number parser itself and export `testDb = drizzle(pool, { schema })` as the substitution target | No longer deferrable: the connection-substitution seam lands in Phase 1 | Phase 1.7 |
| 26 | **Release gates from security audit #1:** configure a trusted client-IP source for auth rate limiting and add regression coverage; wire a production mail provider. Phase 1 now sets `no-store` on page and auth responses, verifies the headers over HTTP, and prevents the console mailer from logging links in production mode. | Deployment hardening | Phase 9.1 |
| 27 | `vite dev` hydration breaks the sign-up POST (pre-existing dev-only issue found in Phase 3: the signup request never fires in dev; production preview works). Investigate the SSR/client hydration mismatch on the signup form before relying on dev-mode flows | Developer experience; production previews unaffected | Phase 9.2 |
| 28 | CSV export on a tested writer (`papaparse` or similar) instead of the hand-rolled formatter | Phase 8 shipped the sanctioned hand-rolled writer (`lib/csv.ts`) with exhaustive RFC 4180 and formula-injection tests; the library remains an option if the column set grows | if columns grow |
| 29 | A tag-composer library (multi-select + completer) if the tag input grows beyond suggestion chips | The current input satisfies AC12.1 | — |
| 30 | A URL-state serialization library if filters grow past month / type | Hand-rolled `?month=` and filter params are small today | — |
| 31 | Serve `dateFormat` from route loaders (a profile read function) so the first server-rendered paint already uses the preference | The client hook narrows the session after hydration; loaders would avoid the post-hydration settle | — |
| 32 | Upstream `@tanstack/react-start` / `start-server-core` skew: delete the `client` project's `optimizeDeps.exclude` in `vitest.config.ts` once `start-server-core`'s imports map declares `#tanstack-start-entry`; consider filing an upstream issue | Beta-channel skew, documented in `vitest.config.ts` (verify command in its comment) | upstream release |
| 33 | Deeper client coverage for stacked-dialog focus behaviour (one test today) | `focus-trap-react`'s trap stack handles stacking; more tests optional | — |
| 34 | Calendar list caps (rules 200, day entries 500) truncate silently — surface a "showing the first N" note or paginate if a real calendar outgrows them | Iteration-1 volumes make caps unreachable; noted by the Phase 4 review | when data grows |
| 35 | Rate-limit failed bearer attempts on `POST /api/cron/recurring` (fixed-window per source IP on 401s) | Accepted in security audit #2 — the mandated ≥32-char secret makes online guessing negligible; harden if the route is ever exposed beyond a private network | Phase 9.1 |
| 36 | Insight thresholds are INR-denominated minor units: the ₹500 spike leg and the slope minimum never fire for other currencies. Fine while the service is single-currency; revisit with per-currency thresholds when multi-currency lands (FX note, ADR-0005) | Documented simplification, pinned by tests | multi-currency |
| 37 | **Fixed in the MVP trial.** Anonymous direct visits to Transactions and Calendar now redirect before loaders run. | Regression coverage in the authentication and smoke journeys | — |
| 38 | ~~The deep-linked `?categoryId=` transactions pre-filter is invisible~~ **Shipped in Phase 8**: the URL-driven filter bar shows dismissible active-filter chips with one-click Clear, including the deep-linked category | Deep links come from insight cards | Resolved in Phase 8 |
| 39 | ~~Subscription-audit insight card (Architecture §8 initial set)~~ **Shipped in Phase 8**: folded into the health score's subscription-load component — same monthly-equivalent cost model over recurring rules | The four AC7.5-feasible rules shipped in Phase 5 | Resolved in Phase 8 |
| 40 | ~~`MONTH_EXPENSES_CAP=500` truncation (> 500 expense transactions in one month) is untested~~ **Shipped in Phase 8**: an edge test pins the cap's behaviour (largest-first subjects) | Iteration-1 volumes make the cap unreachable in practice | Resolved in Phase 8 |
| 41 | drizzle-kit regression: it now emits `"public".`-qualified FK/enum SQL even for untouched schema files (reproduced on pre-Phase-6 files), which breaks the schema-per-process test migrations — migration 0006 was hand-normalised to search_path-relative names | Iteration continues; each `db:generate` needs a read-and-normalise pass | next migration / tooling chore |
| 42 | Budgets are INR-only: `listForMonth` compares budget amounts against INR spend, so non-INR spend on a budgeted category appears in neither budgets nor unbudgeted (unbudgeted non-INR rows DO appear, sorted by raw minor units across currencies — cosmetic). Schema is currency-ready; needs the FX/currency decision from ADR-0005's multi-currency note | Documented Phase 6 simplification, pinned by tests | multi-currency |
| 43 | `assertBalance`'s >9e15 branch in the net-worth service is unreachable via the public path — parseAmount caps input at 13 rupee digits (9,999,999,999,999.99). Kept as defence-in-depth; revisit only if the wire contract ever widens | Pinned as contract by the Phase 7 edge suite | — |
| 44 | Net-worth snapshots list shows future-dated rows (the series/current reads clamp at today, the audit list deliberately does not). Hide or badge future rows if that reads oddly in the UI | Design choice recorded in Phase 7 | when wanted |
| 45 | Guided first use with contextual empty states | Let people skip setup, add a real purchase, see its effect and optionally add their next bill. Avoid requiring a complete budget or account history. | Existing quick-add and recurring forms |
| 46 | Repeat recent and clearer transaction rows (implemented for the MVP trial) | Show category icons with text, align amounts and distinguish generated entries. Let users reuse a recent purchase with today's date, review the amount and explicitly save a new entry. | Existing transaction form and day groups |
| 47 | Weekly review with direct actions | Show the last seven days of recorded spending, affected monthly budgets and bills due in the next seven days. Let users inspect generated entries, correct mistakes and add missing purchases. Distinguish missing records from confirmed zero spending. | Existing calendar, filters and budgets. Skipping a generated occurrence depends on #5. |
| 48 | Cash available until a chosen date | Start from confirmed spendable cash today. Deduct unpaid commitments before the next income and a user-chosen reserve. Show the calculation, shortfall and balance timestamp. Exclude expected income, avoid double-counting paid bills and require confirmation of uncertain items. | Prototype with manual confirmation. Automatic balances depend on #1. |
| 49 | Consistent controls and feedback across pages | MVP update covers shared cards, transaction rows, history, dialog spacing and Undo contrast in both themes. Follow up on empty states, keyboard focus and long amounts across the remaining forms. | Coordinate with the Phase 9 accessibility audit (9.4) |
| 50 | Optional dashboard preferences | Let people pin or hide sections and restore the default order. Test whether simpler defaults solve the problem first. | Feedback from #47 |
| 51 | Trace concurrent queries on a single PostgreSQL client | The test run raised a pg deprecation warning. Locate the call sites with a warning trace and verify transaction behavior before upgrading. | Before pg 9 |
| 52 | Investigate aborted requests in production preview | A passing browser journey logged an unexpected aborted request. Reproduce during navigation and distinguish client cancellations from actual failed saves before changing error reporting. | Reproduce with the visual journey |
| 53 | Benchmark dashboard loading with realistic history | Check the PRD target of under one second with about 5,000 synthetic transactions. Record cold and warm timings and isolate slow queries before optimizing. | Phase 9 performance work |
| 54 | Reconcile each account and review exceptions | Match evidence across sources, flag missing activity and show differences against confirmed closing balances. | #1, #2, #5 |
| 55 | Android companion paired by QR | Test opt-in local SMS extraction for historical and new bank alerts, device removal and permission denial. | #54, platform approval and privacy review |
| 56 | Selected alert import | Share or paste a single bank message for preview and correction without connecting an inbox. | #54 |
| 57 | Consent-based bank refresh in India | Validate feasibility of Account Aggregator access and supported accounts with an eligible partner. | #54, regulatory and commercial review |
| 58 | Loan ledger and EMI schedule | Start with outstanding principal, annual rate, remaining term, next due date and lender EMI. Model monthly reducing balance with zero-rate handling, paise rounding and final installment adjustment. Show principal, interest, fees, payoff date and total remaining interest. Recalculate on rate changes and prepayments. Keep lender-confirmed splits separate from projections. | #1, #5, #54 |
| 59 | Holdings by broker, folio and instrument | Manual entry or broker file and [consolidated account statement](https://investor.sebi.gov.in/consolidated_account_statement.html) import. Preserve fractional units and cost when known. Snapshots verify positions without inventing trades. | #1, #54 |
| 60 | Dated stock and mutual fund valuations | Separate holdings refresh from price refresh. Start with manual or statement prices. Show stale or missing values explicitly. Assess [AMFI NAV reports](https://www.amfiindia.com/net-asset-value/nav-download) and licensed stock feeds before automated use or redistribution. | #59, data rights review |
| 61 | Extend the simulator with loan and savings comparisons | Compare prepayment, higher EMI, rate changes and goal dates without posting simulated transactions. Surface assumptions and estimated cash impact. | #48, #58 |
| 62 | Optional read-only financial assistant | Answer spending and wealth questions with linked records, date ranges and coverage gaps. Use deterministic calculations, explicit opt-in and minimal data access. No autonomous transactions. | Reliable ledger, privacy review and answer-quality tests |
