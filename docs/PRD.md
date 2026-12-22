# PRD — Expense Tracker, iteration 1

Status: approved v1 (2026-12-11). Companion documents: [Architecture](ARCHITECTURE.md),
[Implementation plan](IMPLEMENTATION_PLAN.md), [Decisions](DECISIONS/README.md).

**Amended 2026-12 (owner-directed, iteration 1):** the calendar is a real month grid with day totals,
a day sheet and the 30-day list below it (AC6.1–AC6.6); Settings gains a date display format
(AC17.1).

**Proposed credit card extension.** F18 defines manual card purchase and repayment tracking.
See the [delivery plan](CREDIT_CARD_IMPLEMENTATION_PLAN.md) and [ADR-0018](DECISIONS/0018-credit-card-repayments.md).

## 1. Goals

| # | Goal |
| --- | --- |
| G1 | Record income and expenses in seconds, manually, from phone or laptop. |
| G2 | Recurring income and outflows (salary, SIPs, subscriptions, rent, EMIs) post themselves and stay historically accurate. |
| G3 | See where the money goes — dashboard, budgets and plain-language insights — without AI. |
| G4 | Track net worth over time from manually entered balances. |
| G5 | Be secure by construction and ready for later features (bank feeds, multi-currency, shared accounts). |

## 2. Success criteria

- An expense can be logged in under 5 seconds with quick-add.
- A rent rule created on the 31st posts on the last day of every month, with no duplicates, even after weeks without opening the app.
- Automated tests prove user A can neither read nor modify user B's data.
- Dashboard for one month answers in under 1 s on typical data (up to ~5,000 transactions).
- A fresh clone runs in under 10 minutes by following the README.
- `pnpm check` is green on every commit; CI enforces it.

## 3. Users

- **Owner** — the only real user in iteration 1. Uses it daily on a phone and weekly on a laptop. Cares about speed of entry, trust in the numbers, and a calm UI.
- **Future household members** — out of scope, but nothing in the data model may block them (every row has an owner).

## 4. Assumptions

| # | Assumption |
| --- | --- |
| A1 | Multi-user by design, single user in practice. Sign-up is behind `SIGNUPS_ENABLED`. |
| A2 | Email verification and password reset need email. Dev "sends" by printing links in the server console; tests read a file outbox; a real provider is configured at deployment. |
| A3 | Google sign-in is shown only when Google credentials are configured. |
| A4 | Recurring rules auto-post real transactions on their due date. |
| A5 | No automatic backfill: a new rule with a past start date generates from today; resume after a pause never backfills. |
| A6 | Month-end policy: a rule on the 29th–31st runs on the last day of a shorter month, then returns to the original day. |
| A7 | Until opt-in, investment outflows count as spending. After opt-in, savings equal income minus consumption spending. Savings include contributions. Divide savings by income for the savings rate, leaving it undefined at zero income. |
| A8 | Transactions are not linked to net-worth accounts in iteration 1. |
| A9 | Budgets are per expense category with a period kind — monthly by default; rollover or annual on opt-in; changes apply from the current month on. Allowances are derived on read, so a backdated transaction recalculates later carried allowance; the forms warn, they do not block. |
| A10 | A transaction has a calendar day, not a time. Days are interpreted in the user's timezone (default Asia/Kolkata). |

## 5. Features, stories and acceptance criteria

### F1 Account and authentication

*Stories:* sign up with email and password · verify the email · log in and out · reset a forgotten password ·
sign in with Google · keep a public deployment closed to strangers.

- **AC1.1** Sign-up needs a valid email, a password of at least 8 characters and a name. The account cannot be used until the email is verified.
- **AC1.2** Registering an email that already exists returns the same response as a fresh sign-up (no account enumeration).
- **AC1.3** The verification link marks the email verified. Expired or invalid links show a friendly message with a "Resend" action.
- **AC1.4** Wrong credentials show one generic message. Repeated failures are rate-limited (enabled in production, explicitly configured in tests).
- **AC1.5** The session lives in an httpOnly, database-backed cookie: it survives a server restart, logout revokes it, logged-out visitors are redirected to `/login`, and authenticated pages and data responses are never cached.
- **AC1.6** Password reset: request → single-use link (valid 1 hour) → new password → all existing sessions revoked. An unknown email gets the same response as a known one.
- **AC1.7** "Continue with Google" is hidden unless Google credentials are configured.
- **AC1.8** With `SIGNUPS_ENABLED=false` the sign-up page and sign-up endpoint are disabled.
- **AC1.9** A new account is seeded with the default categories (F2) and settings INR / Asia/Kolkata.
- **AC1.10** Authorization: every read and write is scoped to the signed-in user. Automated tests prove, for every resource, that user A cannot read or modify user B's rows; guessing another user's id yields 404.

### F2 Categories

*Stories:* use sensible defaults · add, rename, recolor and re-icon · archive what I no longer use · delete safely.

- **AC2.1** Defaults — expense: Food & Dining, Groceries, Rent, Transport, Utilities, Shopping, Health, Entertainment, Subscriptions, Investments/SIP, Education, Travel, Other. Income: Salary, Freelance, Interest/Dividends, Gifts, Other. Each gets a distinct colour and icon.
- **AC2.2** Add: name (1–40 characters, unique per user and kind, case-insensitive), colour from a palette, icon from a fixed set.
- **AC2.3** Rename, recolor and re-icon apply immediately everywhere, including history.
- **AC2.4** Archive hides a category from pickers but keeps its history and reports. Unarchive restores it. Archiving is blocked while an active recurring rule or budget uses it, with a clear explanation and links.
- **AC2.5** Delete is possible only when no transaction (including trash) references the category. Otherwise the UI offers "Move N transactions to…" then delete, or "Archive instead". Orphans are impossible (database-enforced).
- **AC2.6** Seeded categories behave exactly like user-created ones.
- **AC2.7** Every expense category has a fixed/variable flag used by insights. Seeds: Rent, Utilities and Subscriptions are fixed by default.

### F3 Transactions (one-time income and expense)

*Stories:* record an expense or income · find and fix mistakes · browse by month · recover from a mis-tap.

- **AC3.1** Fields: amount (> 0, at most 2 decimals), date (defaults to today in the user's timezone), category (filtered by kind), tags, notes (≤ 500 characters).
- **AC3.2** The list is newest first, grouped by day with day totals, 50 per page with "Load more". Each row shows amount, category chip, tags, note and a "recurring" badge when generated by a rule.
- **AC3.3** Every field is editable; all reports update immediately.
- **AC3.4** Delete is soft: the row moves to Trash and can be restored. Soft-deleted rows are excluded from every total, report and export.
- **AC3.5** Every create, edit, delete and restore records a revision (when, which fields changed) visible on the transaction.
- **AC3.6** Invalid input (zero, negative, more than 2 decimals, impossible date, a category of the wrong kind or belonging to another user) is rejected on the server with a field-level message.
- **AC3.7** Empty state shows an illustration and "Add your first expense".
- **AC3.8** Month and type filters work without leaving the page and are reflected in the URL.

### F4 Quick-add

- **AC4.1** Opens with the `n` key (ignored while typing in a field) and with a floating button on mobile.
- **AC4.2** Flow: type amount → pick a category (five most recent first, searchable) → Enter saves. Date defaults to today; a toggle switches expense/income.
- **AC4.3** The dialog traps focus, Escape closes without saving, focus returns to the trigger.
- **AC4.4** Saving shows a confirmation and the list updates without a full page reload.
- **AC4.5** Opening to saved takes under 5 seconds (stopwatch check).

### F5 Recurring income and outflows

*Stories:* set up salary, SIPs, subscriptions, rent and EMIs once · trust that history is right · pause or cancel.

- **AC5.1** A rule has: kind, title, amount, category, frequency (weekly / monthly / quarterly / yearly), start date (default today), optional end date, notes.
- **AC5.2** On each due date a real transaction is created in the user's timezone. Generated transactions are normal, editable transactions labelled "from rule ‹title›".
- **AC5.3** Generation is idempotent: repeated or concurrent runs never duplicate. After six weeks away, the next open shows all six missed occurrences with their correct past dates.
- **AC5.4** A rule on the 29th–31st runs on the last day of shorter months and returns to the original day afterwards. Leap-day rules follow the same rule for February.
- **AC5.5** Pause stops generation; Resume continues from the resume date without backfill; Cancel is final for the future and keeps history. An end date is respected inclusively.
- **AC5.6** Editing amount, category or title affects only occurrences not yet generated.
- **AC5.7** A rule never backfills before its creation day; the form explains this.
- **AC5.8** The list shows next due date, frequency and yearly cost, with filters by status.
- **AC5.9** "Make recurring" on an existing transaction pre-fills a new rule.
- **AC5.10** A rule that has generated transactions cannot be deleted, only cancelled.

### F6 Upcoming bills calendar

- **AC6.1** A month grid for the selected month (`?month=`, default the current month): each day shows per-currency income and expense totals — posted transactions plus recurring projections. Below the grid, a chronological "next 30 days" list with its period total: title, amount, category colour, due date, days until due.
- **AC6.2** Bills due today are marked "Posts today", in the grid and the list.
- **AC6.3** Only active rules project; end dates are respected. Each occurrence counts exactly once: once the ledger has posted, the day counts the transaction itself and never also the projection — a generated transaction later moved to Trash still counts as posted, not as a projection. Totals are grouped per currency, never summed across.
- **AC6.4** Selecting a bill opens its rule.
- **AC6.5** With no rules at all, a slim explainer banner with a "Create a rule" action sits above the grid.
- **AC6.6** Clicking a day opens a day sheet: posted transactions first (income before expense; generated ones carry a "Recurring" badge), then projected entries labelled "Upcoming", with the day's per-currency totals.

### F7 Dashboard and insights

- **AC7.1** Month selector defaults to the current month (user timezone) with previous/next and "Today".
- **AC7.2** KPIs — Income, Expenses, Savings, Savings rate — equal the sums of that month's transactions. After opt-in the dashboard also shows **Income after spending and investments** (savings minus contributions): the money left after consumption and this month's contributions, before goals and upcoming bills — never an account balance.
- Before opt-in, monthly investments show expenses in flagged categories and remain in expenses. Preview changes by month and category and allow exclusions before confirmation.
- After opt-in, monthly investments count posted contributions once, less refunds in their receipt month. Exclude these rows from consumption spending. Keep the original expense kind and ID. The Investment flag defaults new entries only. Record reviewed changes with revisions.
- Calculate each currency separately. Cash & Bank deducts cash contributions and card repayments. Card purchases and refunds have no immediate cash effect. Unknown expense payment methods leave cash flow incomplete.
- **AC7.3** Charts: income vs expenses vs savings (12 months), spending by category (top 8 + Other), month-over-month trend, fixed vs variable split.
- **AC7.4** Soft-deleted rows are excluded; generated recurring transactions are included.
- **AC7.5** Insight cards are rule-based and plain-language, each with "Why am I seeing this?" and a link. Minimum set: category spike, budget warning, unusually large transaction, fastest-growing categories, savings-rate drop.
- **AC7.6** Empty months show a helpful empty state; loading shows skeletons; each chart has a text equivalent.
- **AC7.7** The monthly read model is computed in SQL. One December contract fixture holds every reporting surface — dashboard, budgets, calendar, CSV export, the paginated list and MCP — to the same numbers, per the reporting contract in Architecture §8 (`tests/server/reporting-contract.server.test.ts`).

### F8 Budgets

- **AC8.1** Set, edit and remove a budget per expense category. A budget remains one row per category per month and carries a period kind — `monthly` (reset, the default), `rollover` or `annual`, mutually exclusive. Existing budgets behave exactly as they do today until their owner opts in.
- **AC8.2** Per category: budget, spent, remaining and a progress bar. The state and the remaining figure compare spend with the allowance — base plus carried-in for a rollover budget, the limit otherwise (AC8.7, AC8.8). States, computed in integer paise and never from rounded percentages: OK (< 80 % used), Warning (≥ 80 % and < 100 %), At limit (exactly 100 % — not an overrun), Over (> 100 %). Every budget carries a plain-language reason for its state, composed on the server and shown wherever the state is. A zero budget cannot be stored; a zero budget with no spending is not an overrun, and with any spending it is over.
- **AC8.3** A change applies from the current month on; earlier months keep the value they had, and past months are refused. An amount edit keeps the current month. Switching the period defaults to the next month — a period changed mid-month has ambiguous carry — though the server still accepts the current month when a client sends it.
- **AC8.4** The dashboard shows a budget summary and budget cards: a warning card from 80 %, a critical card when a budget is exceeded, and an informational card when a budget is used exactly to its limit. A fixed commitment (a category marked fixed) that is paid exactly to its limit raises no card.
- **AC8.5** Unbudgeted categories are listed with their spend and a one-click "Set budget". The page states how much of the month's spending has a budget and how much does not, and that budgets count consumption only: investment contributions and card repayments are never counted.
- **AC8.6** Budgets of archived categories are hidden and not counted.
- **AC8.7** A rollover budget carries unused allowance into the next month. Contiguous rollover rows for one category form a run; months before the run never contribute, and the run's first row carries an explicit opening carry-in typed by the user (default zero, never computed). Each month of the run: allowance = carry-in + base; carry-out = max(0, allowance − spend), clipped to an optional cap; only a positive remainder carries, and a deficit resets to zero next month. The travel fixture pins this in paise: base 5,000, opening 0, nothing spent for two months, then 12,000 spent in the third — carry-in 10,000, allowance 15,000, carry-out 3,000, and the fourth month's allowance is 8,000.
- **AC8.8** An annual budget limits the calendar year containing the viewed month: spend counts from 1 January through the end of the viewed month, including months before the row existed; the allowance is the limit, and nothing carries. The dialog suggests funding limit ÷ 12 a month, rounded to the paisa, and shows pace — used against the months elapsed (1–12). Switching to annual defaults to next January; choosing the current year is deliberate, and the preview shows the year-to-date spend.
- **AC8.9** Every reader agrees on the allowance: the budget card, the dashboard strip, the insight rule, the health score and MCP show the same breakdown — base plus carried in — from the same derived figures. The budget card states that carried allowance is permission to spend, not money set aside.
- **AC8.10** Adding or editing a transaction dated in an earlier month shows a non-blocking warning: past reports and any carried budget allowance from that month onward are recalculated. The warning never blocks the save.

### F9 "Where can I cut?"

- **AC9.1** A section with the fastest-growing categories (3-month trend), the most unusually large transactions (top 5) and a subscription audit.
- **AC9.2** Subscription audit: every active recurring rule with frequency, amount and yearly cost, sorted by cost, plus the yearly total. Paused and cancelled rules are listed separately.
- **AC9.3** Each suggestion states its reasoning and links to the related transactions or rule.

### F10 Net worth

- **AC10.1** Accounts have a name, type (asset / liability), kind (bank, cash, investments, property, loan, card, other) and currency. Add, rename, archive.
- **AC10.2** "Update balances" takes a date (default today) and a balance per account. Saving the same date again overwrites that date's snapshot; past dates can be entered or corrected.
- **AC10.3** Current net worth = the sum of signed asset and liability balances from each account's latest snapshot, with a breakdown.
- **AC10.4** A chart shows net worth over time (assets, liabilities, net). An account counts from its first snapshot.
- **AC10.5** Values in crores and paise are exact.
- **AC10.6** No accounts yet → explainer and a call to action.

### F11 Savings goals

- **AC11.1** Create a goal (name, target amount, optional target date); add funds or withdraw (amount, date, note); see progress, remaining amount and the monthly saving needed for the target date.
- **AC11.2** Goals with entries can only be archived, not deleted.
- **AC11.3** Goals are manual trackers: entries do not create transactions and do not change net worth. The UI says so.

### F12 Tags, search and filter

- **AC12.1** Tags are free text, unique per user ignoring case, with suggestions from existing tags, and removable.
- **AC12.2** Transactions can be filtered by text, date range, type, categories, tags, amount range and "recurring only". Filters live in the URL and can be cleared in one action.
- **AC12.3** Search ignores case, treats wildcards as text, and is paginated.

### F13 CSV export

- **AC13.1** Export the transactions of a date range to CSV that opens cleanly in Excel and Google Sheets, with amounts as decimal numbers in rupees.
- **AC13.2** Columns: Date, Type, Category, Amount, Currency, Tags, Notes, Recurring rule. ISO dates, UTF-8.
- **AC13.3** Export respects the current filters, requires a session, and neutralises cells starting with `=`, `+`, `-` or `@`.
- **AC13.4** Exported amounts are exact.

### F14 Soft delete and edit history

- **AC14.1** Trash lists deleted items with their deletion date; each can be restored or permanently deleted (with confirmation); the trash can be emptied.
- **AC14.2** Edit history for transactions, rules, budgets, goals and accounts lists each change with its timestamp and changed fields.
- **AC14.3** Restored items reappear in reports.

### F15 What-if simulator

- **AC15.1** Inputs: monthly saving, one-time lump sum, years, expected annual return, inflation, annual step-up of the saving.
- **AC15.2** Outputs: nominal corpus, inflation-adjusted corpus, total invested, growth, a yearly table and a chart.
- **AC15.3** Nothing is saved. The page states it is an illustration, not advice.

### F16 Financial health score

- **AC16.1** A 0–100 score built from five published components, each showing its inputs and points.
- **AC16.2** Missing data is handled explicitly ("needs N months") with neutral partial scoring that is explained.
- **AC16.3** The formula and its constants live in one documented, unit-tested file.
- **AC16.4** Budget discipline gives a budget used exactly to its limit the same full credit as one still under it; a warning earns half and only an overrun earns none.

### F17 Settings

- **AC17.1** Profile name, timezone (IANA list, default Asia/Kolkata), and default currency shown as INR with a note that more currencies come later — plus a date display format (default `DD MMM YYYY`; alternatives `DD/MM/YYYY`, `MM/DD/YYYY`, `YYYY-MM-DD`) chosen from a live-previewed select. Every calendar day in the app renders in the chosen style.
- **AC17.2** Theme: light, dark or system, persisted.
- **AC17.3** Change password and sign out everywhere.

### F18 Credit card spending and repayments (proposed)

- **AC18.1** Set up an owned card with a name, currency, opening day and signed opening amount owed. An explicit zero is valid. Optional settings include issuer, nickname, last four digits, credit limit, statement day and due day. Statement and due days are preferences. Card setup accepts only structured fields and rejects credentials, full card numbers and raw statements. Card settings and calculated debt are separate from manual Net Worth accounts and snapshots.
- **AC18.2** Record a purchase, fee or interest as a card expense. Record a refund on the day received against the card and original expense category. Repayments from the built-in Cash & Bank source each create one transfer with a destination card and no category. Cash & Bank represents recorded movements and has no balance.
- **AC18.3** Purchases count toward spending. Refunds reduce spending. Repayments reduce recorded cash flow and card debt. The dashboard shows recorded cash flow separately from spending and savings and marks cash flow incomplete when an expense has an unknown method.
- **AC18.4** Outstanding debt as of a selected day starts with the opening amount and includes active card activity from the opening day through the selected day. It includes unbilled activity and is labelled separately from the statement amount due. Earlier activity appears in history and affects spending or cash flow according to its kind. Debt before the opening day is unknown. Debt and overpayment credits are shown separately across cards.
- **AC18.5** Keep the payment method unknown on existing expenses until the user assigns it. Default new ordinary entries to Cash & Bank. A user can review and convert a historical bill expense in place to a repayment, with a revision and undo. Historical conversion requires explicit selection.
- **AC18.6** Once enabled, the web app and authorized MCP requests use the same validation and reporting rules. A connected agent can preview statement-derived setup fields, apply reviewed changes and read back the result. Setup creates no activity. Statement lines are recorded or matched only at the user's direction.

## 6. Non-functional requirements

**Security.** Passwords hashed by the auth library, never by us. httpOnly, Secure, SameSite cookies. Server-side validation on every input. CSRF protection on every mutation. Rate limiting on authentication. Secure headers. Secrets only through env. No financial data in logs. Dependency audit in CI.

**Authorization.** Ownership enforced in the data-access layer and backed by database constraints — never only in the UI. Proven by tests.

**Data integrity.** Money as integer minor units. All arithmetic server-side. Every change has a migration. Foreign keys, constraints and the required indexes.

**Performance.** Aggregates computed in SQL. Lists paginated. Dashboard under 1 s on typical data.

**Accessibility.** Labels on every control, visible focus, keyboard-complete flows, text alternatives for charts, contrast of at least 4.5:1 for text.

**UX.** Calm, mobile-first, consistent daisyUI components. Empty, loading and error states designed for every screen. Indian number formatting (₹1,50,000.00).

**Reliability.** Recurring generation is deterministic and idempotent. A failure in one rule never blocks the rest of the app.

**Privacy.** No analytics or tracking in iteration 1.

**Reproducibility.** Clone → run in under 10 minutes, documented and tested from a clean clone.

## 7. Non-goals for iteration 1

- Bank or card integrations, automatic import, CSV import.
- Multiple currencies with conversion (the schema is ready; the UI is INR only).
- Shared or household accounts, roles and permissions beyond "owner".
- AI-generated insights, forecasts beyond rule-based ones.
- Notifications (email, push) for bills or budgets.
- Native or offline-capable mobile apps.
- Receipts, attachments, OCR.
- Double-entry accounting, general transfers between accounts, bank balances, statement reconciliation and EMI amortisation schedules (an EMI is a recurring rule). The proposed transfer exception is a recorded repayment from Cash & Bank to an owned credit card (F18).
- Market prices for investments.
- A public API.
- Multiple languages.
