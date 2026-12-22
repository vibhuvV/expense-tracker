# Architecture — Expense Tracker, iteration 1

Companion documents: [PRD](PRD.md), [Implementation plan](IMPLEMENTATION_PLAN.md), [ADR log](DECISIONS/README.md).
Versions below were checked against npm and the official docs on 2026-12-11.

## 1. Stack

| Concern | Choice | Pinned | Why / note |
| --- | --- | --- | --- |
| Runtime, language | Node.js + TypeScript strict | Node 26, TS ~6.0.3 | Node 26 ships native `Temporal`. TS 7 is `latest` but typescript-eslint accepts `< 6.1` (ADR-0012). |
| Framework | TanStack Start (React 19, TanStack Router, Vite) | 1.17x, exact | Stable; server functions, file routes, SSR, global middleware (ADR-0001). |
| Database | PostgreSQL | 18, Docker Compose | Constraints and SQL aggregates for money data (ADR-0002). |
| ORM and migrations | Drizzle ORM + drizzle-kit | 0.45.x / 0.31.x | `latest` is 0.45; v1 is release-candidate. **Write v0 syntax** (column name is an argument). |
| Driver | node-postgres (`pg`) | 8.x | Pool `connect` hooks give each test process its own schema. |
| Auth | Better Auth | 1.7.x | Drizzle adapter, DB sessions, built-in rate limiting and CSRF checks (ADR-0003). |
| Validation | Zod | 4.x | One schema for types, server validation and forms (ADR-0010). |
| Server state, forms | TanStack Query 5, TanStack Form 1, `@tanstack/zod-adapter` | | Same family as the framework; SSR dehydration built in. |
| UI | Tailwind CSS 4 + daisyUI 5, lucide-react | | Accessible themed components (ADR-0011). |
| Charts | Recharts | 3.x | Declarative React; colours bound to daisyUI CSS variables. |
| Dates and time zones | Native `Temporal` (engine, services), `date-fns` 4.4.0 (display helpers) | exact | Calendar days are ISO strings; recurrence math stays `Temporal`, with `date-fns` inside `src/lib/dates.ts` (ADR-0006 as amended). |
| Dialogs, popovers, date picker | focus-trap-react 12, @floating-ui/react-dom 2, react-day-picker 10 | exact | Shared `Modal` and `TooltipButton` components. Tooltips use Floating UI for positioning and native popovers for layering. The picker accepts and returns ISO day strings. |
| Tests | Vitest 5 (`@vitest/browser-playwright`), Playwright, Testing Library | | ADR-0013. |
| Tooling | pnpm, ESLint 10 (`@tanstack/eslint-config`), Prettier 3, lefthook + lint-staged, GitHub Actions | | |

Exact versions live in `package.json` (pnpm `save-exact`). Dependency policy (owner, 2026-12 — ADR-0012
as amended): prefer a well-tested package over hand-rolled logic, adopted pinned exactly; swapping the
core stack still needs owner sign-off, as does auth or a destructive migration. Adopted under this
policy in Phase 4: `focus-trap-react`, `date-fns`, `react-day-picker`. Upgrades remain deliberate
tasks with an ADR update.

## 2. How a request flows

```mermaid
flowchart TB
  subgraph client["Browser (client bundle)"]
    C["Route component · form · chart"]
    Q["TanStack Query"]
    C --> Q
  end
  subgraph server["Server (server bundle)"]
    MW["Global middleware (src/start.ts): security headers · CSRF · session"]
    FN["Server function: sessionMiddleware → Zod validator"]
    FR["Freshness guard: recurring materialiser (once per user per day)"]
    SVC["Service: business rules · ownership · revisions"]
    REPO["Repository: scoped by user_id"]
  end
  Q -- "typed RPC" --> MW --> FN --> FR --> SVC --> REPO
  REPO -- "Drizzle" --> DB[(PostgreSQL)]
```

Example — quick-add an expense:

1. The dialog calls the mutation, which calls `createTransaction` — a protected server function (a literal chain attaching `sessionMiddleware`).
2. Global request middleware sets security headers and rejects cross-site requests; the session middleware loads the user.
3. The freshness guard runs the recurring materialiser if this is the user's first request of the day (§6).
4. Zod validates the input against `features/transactions/schema.ts`.
5. `createTransaction(scope, input, now)` checks that the category belongs to the user (scoped repository), inserts the row plus a revision row in one transaction, and returns a DTO.
6. The client invalidates the `transactions`, `insights` and `budgets` query keys and shows a confirmation.

Route loaders (SSR and navigation) call the same server functions through `queryClient.ensureQueryData`.

## 3. Folder structure and layering

```text
src/
├─ routes/                  # file routes only — thin: loader + composition (+ /api/* server routes)
│  ├─ __root.tsx  login.tsx  signup.tsx …      # public
│  ├─ _authed.tsx  _authed/dashboard.tsx …     # signed-in shell and pages
│  └─ api/auth/$.ts  api/cron/recurring.ts  api/health.ts  api/export/*.ts
├─ features/<name>/
│  ├─ schema.ts             # Zod contracts + derived types (client-safe) — the boundary's single source of truth
│  ├─ server/
│  │  ├─ functions.ts       # server-function wrappers (may be imported by the client)
│  │  ├─ service.ts         # business rules; throws AppError; no React, no framework
│  │  ├─ repo.ts            # the only place that queries this feature's tables
│  │  └─ queries.ts         # SQL read models (aggregates) — optional
│  └─ components/           # UI
├─ components/  hooks/  styles/          # shared UI, hooks, Tailwind + daisyUI theme
├─ db/
│  ├─ client.ts             # server-only pool + Drizzle instance
│  ├─ owned.ts              # Scope type + owned() ownership helper
│  ├─ migrate.ts  seed.ts   # migrate script; demo data (dev only)
│  └─ schema/*.ts           # Drizzle tables, one file per feature (+ auth.ts)
├─ lib/                     # env.ts errors.ts logger.ts id.ts money.ts dates.ts
├─ server/                  # auth.ts server-fn.ts mailer.ts security.ts (server-only infrastructure)
├─ start.ts                 # createStart(): global request + function middleware
├─ router.tsx               # router + QueryClient + SSR query integration
└─ entry-client.tsx  entry-server.tsx
tests/
├─ unit/  server/  client/  e2e/  helpers/
drizzle/                    # generated SQL migrations + snapshots (committed)
docs/  .opencode/agents/  .github/workflows/
```

**Import rules** (enforced by ESLint `no-restricted-imports` and the schema-guard test):

| Code in | May import | Must never import |
| --- | --- | --- |
| UI (`routes`, `components`, feature `components/`) | components, feature `schema.ts`, feature `functions.ts`, `lib/money.ts` | any `server/` file other than `functions.ts`, `src/db`, `src/server` |
| `features/*/server/functions.ts` | own `service.ts`, `schema.ts`, `src/server/server-fn.ts`, `createServerFn` (literal chains only; protected ones MUST attach `sessionMiddleware`) | any `repo.ts` |
| `features/*/server/service.ts` | own `repo.ts`, other features' `service.ts`, `src/lib` | React, TanStack Start, HTTP |
| `features/*/server/repo.ts` | `src/db/schema`, `src/db/owned.ts`, `drizzle-orm` | services, UI, framework |
| `src/db` | `drizzle-orm`, own schema | application code |

Cross-feature reads go through the other feature's `service.ts` (or an exported read-model function), never its `repo.ts`.

One sanctioned exception to the table above: `features/mcp/server/service.ts` imports `formatDay` from
`src/components/format.ts` to build MCP receipts. The formatter is pure string composition and
byte-identical on server and client (§5), so no framework or hydration boundary is crossed.
Architect-approved for the MCP surface only — do not generalize it.

## 4. Data model

### ERD

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ accounts : "signs in with"
    users ||--o{ categories : owns
    users ||--o{ transactions : owns
    categories ||--o{ transactions : classifies
    users ||--o{ tags : owns
    transactions ||--o{ transaction_tags : has
    tags ||--o{ transaction_tags : applies
    users ||--o{ recurring_rules : owns
    categories ||--o{ recurring_rules : classifies
    recurring_rules ||--o{ recurring_occurrences : generates
    recurring_occurrences ||--o| transactions : posts
    users ||--o{ budgets : owns
    categories ||--o{ budgets : limits
    users ||--o{ net_worth_accounts : owns
    net_worth_accounts ||--o{ net_worth_snapshots : "valued by"
    users ||--o{ savings_goals : owns
    savings_goals ||--o{ goal_entries : funded
    users ||--o{ entity_revisions : owns

    users {
        text id PK
        text email UK
        boolean email_verified
        char default_currency
        text time_zone
        date last_recurring_run_on
    }
    categories {
        text id PK
        text user_id FK
        text name
        category_kind kind
        boolean is_archived
        boolean is_fixed
    }
    transactions {
        text id PK
        text user_id FK
        transaction_kind kind
        bigint amount_minor
        char currency
        date date
        text category_id FK
        text recurring_occurrence_id FK
        timestamptz deleted_at
    }
    tags {
        text id PK
        text user_id FK
        text name
    }
    recurring_rules {
        text id PK
        text user_id FK
        recurring_frequency frequency
        date start_date
        date generate_from_date
        recurring_status status
        bigint amount_minor
    }
    recurring_occurrences {
        text id PK
        text rule_id FK
        date due_date
        bigint amount_minor
    }
    budgets {
        text id PK
        text user_id FK
        text category_id FK
        bigint amount_minor
        date effective_from
        budget_period_kind period_kind
        bigint opening_carry_minor
        bigint carry_cap_minor
    }
    net_worth_accounts {
        text id PK
        text user_id FK
        account_type type
        account_kind kind
        timestamptz archived_at
    }
    net_worth_snapshots {
        text id PK
        text account_id FK
        date as_of_date
        bigint balance_minor
    }
    savings_goals {
        text id PK
        text user_id FK
        bigint target_minor
        date target_date
    }
    goal_entries {
        text id PK
        text goal_id FK
        bigint amount_minor
        date date
    }
    entity_revisions {
        text id PK
        text user_id FK
        text entity_type
        text entity_id
        jsonb diff
    }
```

(`accounts` is Better Auth's sign-in identity table; financial accounts are `net_worth_accounts`.)

### Rules that apply to every application table

- `id text primary key` (UUID generated in application code), `created_at` / `updated_at timestamptz`.
- `user_id text not null references users(id) on delete cascade` and `unique (id, user_id)`.
- A child row references its parent with a **composite foreign key** `(parent_id, user_id) references parent(id, user_id) on delete restrict`. The database therefore cannot link one user's transaction to another user's category, rule or goal (ADR-0004).
- Money columns are `amount_minor bigint` next to `currency char(3)`, with `check (amount_minor > 0)` where negative values are meaningless.
- Day columns are `date` (ISO strings in TypeScript). Deleted rows use `deleted_at timestamptz`.

### Tables

| Table | Columns beyond the common ones | Constraints and indexes |
| --- | --- | --- |
| `users` | Better Auth core (`name`, `email`, `email_verified`, `image`) + `default_currency char(3) not null default 'INR'`, `time_zone text not null default 'Asia/Kolkata'`, `last_recurring_run_on date null` | `unique (email)` |
| `sessions`, `accounts`, `verifications`, `rate_limits` | Better Auth core columns (session token, provider identities and password hash, one-time tokens, rate-limit counters) — exact column list in the ADR-0003 appendix | managed by Better Auth |
| `categories` | `name`, `kind category_kind (expense \| income)`, `icon`, `color`, `is_fixed boolean`, `is_archived boolean`, `is_seed boolean`, `sort_order int` | `unique (user_id, kind, lower(name))` |
| `transactions` | `kind transaction_kind (expense \| income)`, `amount_minor`, `currency`, `date`, `category_id`, `notes`, `recurring_rule_id` (null), `recurring_occurrence_id` (null), `deleted_at` (null) | `unique (recurring_occurrence_id)`; indexes `(user_id, date)`, `(user_id, category_id)`, `(user_id, recurring_rule_id)` |
| `tags` | `name` | `unique (user_id, lower(name))` |
| `transaction_tags` | `transaction_id`, `tag_id`, `user_id` | primary key `(transaction_id, tag_id)`; index `(user_id, tag_id)` |
| `recurring_rules` | `kind`, `title`, `amount_minor`, `currency`, `category_id`, `frequency recurring_frequency (weekly \| monthly \| quarterly \| yearly)`, `start_date`, `end_date` (null), `generate_from_date`, `status recurring_status (active \| paused \| cancelled)`, `paused_on`, `cancelled_on`, `notes`, `deleted_at` | `check (end_date is null or end_date >= start_date)` |
| `recurring_occurrences` | `rule_id`, `due_date`, `amount_minor`, `currency` (snapshot at generation) | `unique (rule_id, due_date)` — the idempotency key |
| `budgets` | `category_id`, `amount_minor`, `currency`, `effective_from` (first day of a month), `period_kind budget_period_kind (monthly \| rollover \| annual)`, `opening_carry_minor` (0 unless rollover), `carry_cap_minor` (null = uncapped), `archived_at` | `unique (user_id, category_id, effective_from)`; checks: non-negative opening carry, positive cap when set, and rollover — or opening 0 and no cap |
| `net_worth_accounts` | `name`, `type account_type (asset \| liability)`, `kind account_kind (bank \| cash \| investments \| property \| loan \| card \| other)`, `currency`, `archived_at timestamptz`, `sort_order`, `notes` | |
| `net_worth_snapshots` | `account_id`, `as_of_date`, `balance_minor bigint` (signed as entered), `currency` | `unique (account_id, as_of_date)`; index `(user_id, as_of_date)` |
| `savings_goals` | `name`, `target_minor`, `currency`, `target_date` (null), `status goal_status (active \| achieved \| archived)` | |
| `goal_entries` | `goal_id`, `amount_minor` (signed), `date`, `note` | |
| `entity_revisions` | `entity_type text`, `entity_id text`, `action revision_action (create \| update \| delete \| restore)`, `diff jsonb` (changed fields before/after) | index `(user_id, entity_type, entity_id, created_at)` |

### Multi-currency readiness (not built in iteration 1)

Every amount is a `(amount_minor, currency)` pair. Every aggregate groups by currency, so nothing ever adds rupees to dollars. Adding currencies later means an FX-rates table, a per-currency minor-unit exponent (from `Intl.NumberFormat` resolved options) and a conversion step in read models — no change to the tables above.

## 5. Money and time

**Money** (ADR-0005). One representation end to end: integer paise.

- `parseAmount(text)` turns user input (`₹1,20,000`, `1500.5`, `1,20,000.75`) into paise and rejects negatives, zero, more than two decimals and non-numeric text. It works on strings and never multiplies floats.
- `formatMoney(amountMinor, currency)` formats with integer math and Indian digit grouping so the server and the browser render identical text (no hydration mismatch from ICU differences).
- Services add, subtract and compare integers. Percentages and ratios may use floats; they are rounded only for display.
- SQL aggregates use `sum(amount_minor)::bigint` and results are checked with `Number.isSafeInteger`.
- TypeScript never uses the JS `bigint` type (it is not JSON-serialisable across server functions).

**Time** (ADR-0006).

- `date` columns travel as `YYYY-MM-DD` strings. No time zone conversion can shift them.
- `todayIn(timeZone, now)` is the single place an instant becomes a calendar day (native `Temporal`, `src/lib/dates.ts`, server-only). The client receives "today" from the server and uses it only as a form default.
- Month ranges are calendar ranges in SQL (`date >= '2026-12-01' and date < '2027-01-01'`). `date_trunc('month', date)` groups by month without any time zone.
- Every time-dependent service takes `now` as a parameter, so tests time-travel instead of waiting.

**Display dates** (owner feature). Calendar days render only through `src/components/format.ts`
(`formatDay`, `formatDayHeading`) in the user's chosen style — `users.date_format` (`DD_MMM_YYYY`
default; `DD/MM/YYYY`, `MM/DD/YYYY`, `YYYY-MM-DD`), carried on the session and edited in Settings
with a live preview. The formatters are pure string composition, so the server and the browser render
byte-identical text — no `Intl` for days, no hydration drift. Timestamps are the exception:
`formatTimestamp` uses `Intl.DateTimeFormat` with an explicit zone.

## 6. Recurring transaction engine

Design goals: deterministic, idempotent, accurate history, no background worker required (ADR-0007, ADR-0008).

**Pure core** — `src/features/recurring/engine/` (no I/O, TDD):

- `occurrencesBetween(schedule, fromDate, toDate)` returns every due date in an inclusive range. Weekly: anchor + 7 days. Monthly / quarterly / yearly: add months or years to the anchor day with `Temporal`'s default `constrain` overflow, so 31 Jan + 1 month = 28 Feb and + 2 months = 31 Mar (the phase does not drift). Feb 29 + 1 year = Feb 28; + 4 years = Feb 29.
- `nextOccurrence(schedule, onOrAfter)` powers "next due" and the upcoming-bills projection.
- `dueDatesForRule(rule, today)` applies the rule's window: nothing unless `status = 'active'`; horizon `= min(today, end_date)`; range starts at `generate_from_date`.

**State on a rule.** `start_date` is the schedule anchor. `generate_from_date` is the first date that may be generated: `max(start_date, today)` when the rule is created (no backfill), reset to today when a paused rule resumes. `end_date` is inclusive.

**Materialiser** — `materializeForUser(scope, now)`:

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant F as protectedFn
  participant E as Recurring engine
  participant D as PostgreSQL
  B->>F: any authenticated request
  F->>F: read session user incl. last_recurring_run_on
  alt already stamped today in the user's timezone
    F->>F: skip materialisation
  else first request of the day
    F->>E: materializeForUser(userId, now)
    E->>D: load the user's active rules
    loop each due date missing from the ledger
      E->>D: BEGIN · insert occurrence ON CONFLICT DO NOTHING RETURNING
      E->>D: insert transaction if a row was returned · COMMIT
    end
    E->>D: stamp last_recurring_run_on = today
    E-->>F: counts
  end
  F->>F: validate input with Zod
  F->>D: handler (service → repository)
  F-->>B: result
```

- **Idempotency.** `recurring_occurrences (rule_id, due_date)` is unique. The ledger row is inserted first with `on conflict do nothing`; only a returned row triggers the transaction insert, in the same database transaction. Re-running, or two requests racing at midnight, can only ever produce one row per due date.
- **History stays accurate.** A generated transaction is a snapshot (amount, category, date). Editing or deleting it later never causes regeneration because the ledger row remains. Purging a generated transaction clears the ledger link in the same transaction (the RESTRICT foreign key would otherwise refuse the delete), but the ledger row stays — the occurrence survives and is never regenerated (ADR-0007).
- **Isolation.** Each rule is materialised in its own transaction. A rule that throws is logged (rule id and error only) and skipped, so one bad rule cannot lock a user out of the app; it is retried the next day.
- **Freshness guard.** `users.last_recurring_run_on` makes the check free after the first request of a user's day (the value arrives with the session). It runs inside `sessionMiddleware` (§7), so no protected read can forget it. Rule mutations that change what is due today also clear the stamp inside their write transaction (`clearRunStamp`): a rule created or resumed with today's first occurrence, and schedule edits (frequency, start or end date). NULL reads as "not run today", so the user's next request re-runs the materialiser — a rule starting today posts on the next request, not tomorrow; the ledger's unique key keeps the extra run duplicate-free (ADR-0008).
- **Optional cron.** `POST /api/cron/recurring` with `Authorization: Bearer <CRON_SECRET>` runs the materialiser for every user with active rules, still one user scope at a time. It is disabled (404) when the secret is unset. `pnpm recurring:run` does the same in development.

**Upcoming bills and the calendar** are a projection, never stored: `occurrencesBetween` over active rules for `[today, today + 30 days]`, shared by the 30-day list, the month grid and the day sheet ([ADR-0016](DECISIONS/0016-calendar-day-grid-read-model.md)).

**Editing rules.** Amount, category and title edits affect future occurrences only. A change of frequency or start date also sets `generate_from_date = max(generate_from_date, today)` so a schedule edit never backfills. Pause sets `status = 'paused'`; Resume sets `status = 'active'` and `generate_from_date = today`; Cancel is terminal.

## 7. Auth and authorization model

**Authentication** (ADR-0003) — Better Auth, mounted as a server route at `src/routes/api/auth/$.ts`, with the `tanstackStartCookies()` plugin last so cookies set on the server reach the response.

- Email + password (`requireEmailVerification: true`), verification and reset mails through the pluggable mailer (ADR-0014), Google OAuth enabled by the presence of `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
- Sessions are rows in `sessions`; the browser holds only an httpOnly, `Secure`, `SameSite=Lax` cookie. `trustedOrigins` is `[APP_ORIGIN]`.
- Rate limiting is built in but must be configured: the library default is 100 requests / 10 s in production and disabled in development. We enable it explicitly, store counters in the database in production, and add stricter `customRules` (3 requests / 10 s) for `/sign-in/email` and `/sign-up/email`. Behind a proxy, the client-IP header must be set to the proxy's header so it cannot be spoofed.
- `databaseHooks.user.create.after` seeds the default categories and settings for a new user.

**Route sessions.** The shared route check uses the incoming cookie during SSR and Better Auth on browser
navigation. It runs before protected child loaders and redirects signed-in visitors away from guest screens.
Explicit reset and verification tokens still reach the callback forms. Successful password sign-in replaces
the current document at the validated local destination, starting with fresh session and query state.

**The security boundary.** TanStack Start's docs are explicit: a route guard is UX, not authorization. The Start
compiler transforms a server function only when `createServerFn(...)` begins a **literal chain assigned to a
simple identifier** — a factory wrapping the chain cannot work (the compiler throws "createServerFn must be
assigned to a variable!"; verified in `@tanstack/start-plugin-core/dist/esm/start-compiler/handleCreateServerFn.js:115-120`).
The Phase 0 `publicFn()`/`protectedFn()` factories are therefore retired (BACKLOG #24):

- `features/*/server/functions.ts` write the literal chains directly. The required shape for every protected
  function:

  ```ts
  export const listX = createServerFn({ method: 'POST' })
    .middleware([sessionMiddleware])
    .validator(zodValidator(listXSchema))
    .handler(({ data, context }) =>
      runProtected(context.requestId, () => listXService(context.scope, data)),
    )
  ```

- `src/server/server-fn.ts` owns the shared pieces:
  - `sessionMiddleware` — `createMiddleware({ type: 'function' }).server(...)` that loads the session, throws
    a 401 JSON response without one, is the freshness-hook point (§6), then calls
    `next({ context: { scope: { userId } } })` and sets `Cache-Control: no-store` on the response.
  - `runProtected(requestId, fn)` — maps `AppError` to a JSON response with its HTTP status and request id;
    unexpected errors are logged (class only) and reduced to the generic 500. Throw the mapped `Response`
    because Start handles function errors before the outer request middleware sees them.
  - Categories validate through `.validator(...)` with a Zod result carried into `runProtected`, so validation
    failures use the same HTTP error format.
- `.middleware([sessionMiddleware])` survives the compiler on both sides, and a middleware's `.server()`
  callback is stripped from the client bundle (verified in `handleCreateMiddleware.js:17` and
  `@tanstack/start-client-core/dist/esm/createServerFn.js`), so no handler code leaks to the browser. The one
  no-session function (`getSession`) simply omits the middleware.
- ESLint: importing `createServerFn` is allowed **only** in `features/*/server/functions.ts` and `src/server/**`,
  banned everywhere else (routes, components, services, repositories); UI imports of `server/` code other than
  `functions.ts` stay banned. That every protected chain attaches `sessionMiddleware` is enforced by a source
  check in the schema-guard test — statically checkable, no new dependency.
- Server routes (`/api/export/*`, `/api/cron/*`) call `requireSession(request.headers)` or check the cron secret themselves; `/api/health` is the only anonymous route.

**Authorization** (ADR-0004) — three layers, in order of strength:

1. **Database.** Composite foreign keys make cross-user references impossible; `on delete restrict` prevents orphaning.
2. **Data access.** A `Scope { userId }` is required to build a repository. Every statement goes through `owned(table, scope)`, which adds `user_id = scope.userId` to selects, updates and deletes and injects it into inserts. There is no unscoped repository in application code.
3. **Proof.** Every service test file includes a two-user block, and a schema-guard test fails the build if a table lacks `user_id`, `unique (id, user_id)` or the composite foreign keys.

**Request hardening.** Global request middleware in `src/start.ts`: `createCsrfMiddleware({ filter: ctx => ctx.handlerType === 'serverFn' })` (required once `src/start.ts` exists), `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`, HSTS in production, and `Cache-Control: no-store` on authenticated responses. Mutations are always POST.

**External MCP surface** ([ADR-0017](DECISIONS/0017-external-mcp-surface.md)). `POST /mcp` is the one
bearer-token route: cookie sessions and the CSRF middleware never apply to it. Gate order per request,
all before JSON-RPC dispatch: token verify (audience-bound to the MCP resource; 401 RFC 9728 challenge)
→ active consent row → per-user DB rate limit on `tools/call` → per-tool scope (`transactions:create`
for the write tool, `transactions:read` for the reads) with RFC 6750 `insufficient_scope` challenges.
Stateless JSON-RPC only — no SSE sessions, nothing shared across instances. Writes are exactly-once
through the `mcp_requests (user, request_id)` ledger, gated by `MCP_WRITES_ENABLED` (default `false`);
Disconnect removes the grant and tokens in one transaction. The eight `oauth_*`/`jwkss` tables are
Better Auth-managed (ADR-0004-exempt); `mcp_requests` / `mcp_rate_limits` follow the full ownership
contract. Detail lives in the ADR.

## 8. Read models: dashboard, insights, calendar, health score

Aggregates are computed in SQL, never in JavaScript loops (ADR-0002). Read models live in `features/<f>/server/queries.ts` and return DTOs shaped by Zod.

- **Monthly KPIs and series.** One grouped query returns `(month, kind, category_id, is_fixed, sum(amount_minor))` for the requested range, filtered by `user_id`, `deleted_at is null` and `currency`. KPIs, the 12-month chart, spending by category and fixed-vs-variable all derive from it.
- **Fixed vs variable.** Fixed = generated by a recurring rule **or** in a category with `is_fixed`.
- **Budgets.** Spent per category for a month, joined to the budget row with the greatest `effective_from` ≤ the first of that month. Each budget row has a `period_kind` — `monthly` (reset, the default), `rollover` or `annual`, mutually exclusive. For `rollover` and `annual` the allowance is derived on read, never stored (ADR-0019): a pure fold in `src/features/budgets/periods.ts` (no SQL; the roadmap's fixtures are its unit tests) walks the category's contiguous rollover runs — allowance = carry-in + base, carry-out = max(0, allowance − spend) clipped to the row's cap, only a positive remainder carried — and an `annual` row counts spend from 1 January through the end of the viewed month against its limit. `buildMonthView` runs the two existing statements plus, only for categories whose current row is `rollover` or `annual`, two more — the row history and one grouped spend-by-month aggregate; a user with only monthly budgets runs exactly today's queries. The status is computed, never stored, by the one integer-exact function `budgetStatus` (`features/budgets/status.ts`), on integer paise and never on a rounded percentage: `ok` below 80 %, `warning` from 80 %, `at_limit` at exactly 100 % — paid exactly to the allowance, not an overrun — and `over` above it (AC8.2, amended by FIN-02). Status, remaining and `reason` compare spend with the allowance (AC8.7, AC8.8); on the wire `budgetMinor` is that allowance (D7), with `baseMinor`, `carryInMinor` and the other parts alongside, so a reader that ignores the new fields still compares spend with the right number. Every reader — budget card, dashboard strip, insight rule, health score and MCP — shows the same base-plus-carried-in breakdown (AC8.9). Every budget carries `categoryIsFixed` (the category's `is_fixed` flag) and a server-composed `reason` (`budgetReason`) that the budgets page and MCP render verbatim; a fixed commitment at its limit reads "Paid in full". The month view also carries `coverage`: per currency, budgeted and unbudgeted consumption and the share as a display fraction, summed from the per-category totals SQL already produced — so it matches the page's two lists by construction. The share is null when it would mislead (no positive spending, or a net-refund month) and a currency is omitted when its spending cannot be totalled as a safe integer; unlike `sumMinor`, this auxiliary figure never fails the page. Budget spent is consumption only: investment contributions and card repayments are never counted. `tests/server/budget-at-limit.server.test.ts` holds the roadmap's December to these rules on every reader. The connector's `get_dashboard_summary` mirrors the view: each `budgets` row carries `status`, `reason` and `categoryIsFixed`, and `budgetCoverage` repeats the coverage array; MCP budget rows also carry `periodKind`, the base, carry-in and carry-out parts and the annual months-elapsed and monthly-funding figures, each with a display string, plus a server-composed `text` line — `reason` extended with the facts only that row carries (what carries forward; months elapsed and the about-X-a-month funding); for a monthly budget it is exactly `reason`.
- **Insight rules** (`features/insights/rules/`) are pure functions over a read model, each returning `{ id, severity, title, body, reason, link }`. Thresholds are constants in one file. Initial rules: category spike (≥ 20 % and ≥ ₹500 vs. last month), budget cards (warning from 80 %, critical above 100 %, informational at exactly 100 % — and none for a fixed commitment paid exactly to its limit), ordered critical, then warning, then the note, by spend within each, unusually large transaction (z-score > 3 with ≥ 5 prior transactions in the category), fastest-growing categories (3-month slope), savings-rate drop.
- **Calendar** ([ADR-0016](DECISIONS/0016-calendar-day-grid-read-model.md)). `calendarMonth(scope, { month, today })` and `calendarDay(scope, { date, today })` in `features/recurring/server/queries.ts`. The month grid is one grouped SQL sum over the half-open month range (`sum(amount_minor)::bigint` grouped by day, kind, currency; live transactions only, future-dated included) merged with engine projections for days ≥ today. The dedupe is ledger-truth per day: past days never project; on today a projection appears only while `recurring_occurrences` has no POSTED transaction for `(rule, due_date)` — a generated transaction later trashed still counts as posted and is never resurrected as a projection. Totals are per currency, never summed across. `calendarDay` returns posted transactions first (income before expense), then the day's projections.
- **Health score** (`features/health-score/`) is a pure function: savings rate 40, budget discipline 20, fixed-cost burden 15, subscription load 10, net-worth momentum 15 — the subscription-load component replaced the subscription-audit insight card (BACKLOG #39). Budget discipline scores each budget with the budgets feature's own status: a budget used exactly to its limit earns full credit like one still under it (AC16.4), a warning half, an overrun none. Missing data gives a neutral score for that component, explained in the UI.
- **Net worth.** Current balances = latest snapshot per account (`distinct on (account_id) … order by as_of_date desc`). History = monthly points from a `generate_series` date axis joined to each account's latest snapshot on or before the date.

**Budget glossary.** *Base* — the configured limit on a budget row. *Carry-in* — unused allowance brought from the month before; a run's first row carries an explicit opening carry-in, typed by the user and never computed. *Carry-out* — the positive remainder passed to the next month, clipped to an optional cap. *Allowance* — what spend is compared with: base plus carry-in for a rollover month, the limit for `monthly` and `annual`. *Rollover run* — a contiguous block of rollover rows for one category; months before it never contribute. *Period kinds* — `monthly`, `rollover` and `annual`, mutually exclusive on one budget.

### Reporting contract

The ONE definition of what a recorded row means for money is `src/db/reporting.ts`
(`isContribution`, `isSpending`, `signedExpenseMinor`, `spendingMinor`, `cashFlowMinor`,
`debtMinor`). Every reader — dashboard, budgets, calendar, CSV export, the paginated list and MCP —
composes those expressions; no surface keeps its own sign rule, so two surfaces cannot disagree.
The contract below holds per currency, per calendar month in the user's time zone, live rows only
(`deleted_at is null`). It replaces the partial tables in the
[credit card](CREDIT_CARD_IMPLEMENTATION_PLAN.md) and [investment](INVESTMENT_IMPLEMENTATION_PLAN.md)
plans; a contract test suite (`tests/server/reporting-contract.server.test.ts`, one December
fixture) holds every surface to the same numbers.

| Recorded row | Income | Consumption | Contributions | Cash & Bank flow | Card debt |
| --- | ---: | ---: | ---: | ---: | ---: |
| Income | + | 0 | 0 | + | 0 |
| Cash & Bank expense | 0 | + | 0 | − | 0 |
| Card expense (purchase, fee, interest) | 0 | + | 0 | 0 | + |
| Contribution in an investment category, after opt-in | 0 | 0 | + | − from Cash & Bank, 0 on a card | + on a card |
| Card refund | 0 | − | − for a refunded contribution | 0 | − |
| Repayment (transfer) | 0 | 0 | 0 | − | − |
| Expense with an unknown payment method | 0 | + | + for a contribution | 0, and the total is marked incomplete | 0 |
| Goal entry | 0 | 0 | 0 | 0 | 0 |

The figures derived from it:

| Figure | Wire name | Definition |
| --- | --- | --- |
| Income | `kpis.income` | Sum of income rows. |
| Consumption | `kpis.expenses` | Sum of spending rows; a refund is negative in the month received. |
| Investment contributions | `investments` | Sum of contribution rows. Before opt-in it is an estimate from current category flags and the rows stay in consumption. |
| Net savings | `kpis.savings` | Income − consumption. Includes contributions after opt-in. |
| Income after spending and investments | `afterSpendingAndInvestments` (dashboard), `incomeAfterSpendingAndInvestments` (MCP) | Savings − contributions. Present only after opt-in; before goals, upcoming bills and opening balances; never a balance. |
| Savings rate | `kpis.savingsRate` | Savings ÷ income; null when income is zero. |
| Recorded Cash & Bank flow | `cashFlow` | Income − Cash & Bank expenses − Cash & Bank contributions − repayments. |
| Card outstanding | `outstandingMinor` | Opening amount + card activity from the opening date through the chosen day. Includes unbilled activity; never an amount due. |

**Completeness.** A period is complete for cash flow when no expense has an unknown payment method
(`cashFlow[].unknownExpenseCount`). Nothing is synced, so "last sync" does not apply. Money is never
invented to close a gap: an unknown method still counts as spending and contributes nothing to cash
flow.

**Reporting glossary.** *Consumption* — spending that is not an investment contribution; refunds
reverse it in the month received. *Contribution* — an expense in an investment category, counted
only after the per-user opt-in; before opt-in the same rows stay in consumption and the dashboard
shows an estimate. *Income after spending and investments* — net savings minus the month's
contributions; the money left before goals and upcoming bills, not an account balance. *Recorded
Cash & Bank flow* — the movement of the single built-in Cash & Bank account during the month, which
has no stored or displayed balance. *Card outstanding* — opening amount plus card activity from the
opening date onward, including unbilled activity; never presented as a statement amount due.
*Complete* — no expense in the period lacks a payment method, so cash flow is not understated.

### Mutation protection (idempotency inventory)

What keeps a recorded figure from being written twice (FIN-01):

| Operation | Protection |
| --- | --- |
| MCP add and bulk add | Request-id ledger; claim and write in one transaction; a failed bulk rolls back. |
| Recurring materialiser | Unique `(rule_id, due_date)`; ledger row inserted first; guarded by `users.last_recurring_run_on`. |
| MCP payment edits | `expectedUpdatedAt`; a stale row rolls back the batch. |
| Payment repair apply and undo | Request id and review digest. |
| Card settings | `expectedRevision`. |
| Rules, budgets, goals, net worth | Per-user advisory lock inside the write transaction. |
| Browser transaction edits | None — the later save wins. Accepted for a single owner; revisit with shared accounts. |

## 9. Errors, logging, caching

**Errors.** `AppError(code, message, { fieldErrors })` with codes `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION`, `CONFLICT`, `RATE_LIMITED`. Middleware maps them to `{ code, message, requestId }` with the right HTTP status. Unexpected errors become a generic message plus a logged request id; stack traces never reach the client. Forms show `fieldErrors` inline; everything else shows a daisyUI alert or toast.

**Logging.** `src/lib/logger.ts` wraps the console with levels and a request id. Allowed: user id, action, route, duration, error class. Forbidden: amounts, notes, emails, tokens, passwords, secret values. The security reviewer greps for logging calls each audit.

**Caching.** Server state lives only in TanStack Query. Query keys are per feature (`['transactions', filters]`, `['insights', 'month']`, `['budgets', 'month']`); a mutation calls the feature's invalidation helper (a transaction change invalidates transactions, insights, budgets, goals, upcoming, calendar and health score together). Authenticated HTTP responses are `no-store`.

## 10. Testing and CI

| Suite | Location | Runner | What it proves |
| --- | --- | --- | --- |
| Unit | `tests/unit/**` | Vitest, node | money parsing/formatting, date and recurrence functions, insight rules, health score, simulator, CSV formatting |
| Server | `tests/server/**` | Vitest, node + real PostgreSQL | services (happy paths, validation, two-user isolation), materialiser idempotency and concurrency, schema guard |
| Client | `tests/client/**` | Vitest browser mode (Playwright provider) | forms, dialogs, theme toggle, quick-add |
| End-to-end | `tests/e2e/**` | Playwright | (1) sign-up → verify → logout → login → reset, (2) quick-add → edit → delete → restore, (3) rule → upcoming bills → generated transaction |

- Each test process gets its own PostgreSQL schema through `search_path` (a pool `connect` hook), so any number of agents can run tests concurrently.
- TanStack Start's test-runner support is experimental, so services import no framework code and run under a plain Vitest project.
- CI (`.github/workflows/ci.yml`): Postgres service → `pnpm install --frozen-lockfile` → create (if missing) and migrate both `expense_tracker` and `expense_tracker_test` (the e2e preview boots against the test database) → typecheck → lint → unit + server tests → build → client tests and E2E → `pnpm audit --audit-level high`.

## 11. Deployment

One web service (Node) plus one PostgreSQL database. The design is compatible with serverless because nothing depends on in-process timers (lazy materialisation) and sessions and rate limits live in the database.

- Release step: apply migrations (`pnpm db:migrate`) before the new build takes traffic. Take a `pg_dump` first; never edit an applied migration.
- Environment: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `APP_ORIGIN`, `SIGNUPS_ENABLED`, `EMAIL_PROVIDER` (+ provider keys), optional `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `CRON_SECRET`.
- Optional daily cron hits `POST /api/cron/recurring`; without it the app is still correct whenever it is opened.
- Phase 9 delivers the Dockerfile, provider-specific guide, backup/restore runbook and mailer setup.

## 12. Extension paths

| Future feature | What changes | What does not |
| --- | --- | --- |
| Bank integrations | New ingestion service writing through `transactions.service`; link transactions to `net_worth_accounts` | Schema ownership model, read models, engine |
| Multi-currency | FX-rates table, currency picker, conversion step in read models, per-currency minor units | `(amount_minor, currency)` columns, grouped aggregates |
| Shared accounts | Membership table, scope gains `householdId`, repositories filter by owner set | Service layer shape, revision log, engine (per scope) |
| Bill reminders / notifications | Consumer of the upcoming-bills projection | Projection and engine |
| Review queue for generated bills | New status on `recurring_occurrences` | Ledger and idempotency key |
