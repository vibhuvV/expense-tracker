# Decision log

Short architecture decision records. Each one is under about twenty lines: Context, Decision, Why, Alternatives rejected, Consequences.
To add one: copy the template, use the next number, link it from the table, and mention it in the relevant phase summary.

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-use-tanstack-start.md) | Use TanStack Start | accepted |
| [0002](0002-postgresql-and-drizzle.md) | PostgreSQL with Drizzle ORM and generated SQL migrations | accepted |
| [0003](0003-better-auth.md) | Better Auth for authentication | accepted |
| [0004](0004-ownership-enforcement.md) | Ownership enforced in the data layer and the database | accepted |
| [0005](0005-money-as-bigint-minor-units.md) | Money as integer minor units in `bigint` | accepted |
| [0006](0006-calendar-dates-and-temporal.md) | Calendar dates as strings, time zones through native Temporal | accepted |
| [0007](0007-recurring-engine-ledger.md) | Recurring engine with an idempotent ledger | accepted |
| [0008](0008-lazy-materialization-and-optional-cron.md) | Lazy materialisation with an optional cron | accepted |
| [0009](0009-feature-folders-and-service-layer.md) | Feature folders with a service layer | accepted |
| [0010](0010-zod-contracts-tanstack-form-and-query.md) | Zod contracts with TanStack Form and TanStack Query | accepted |
| [0011](0011-daisyui-5-and-recharts.md) | daisyUI 5 on Tailwind CSS 4, Recharts for charts | accepted |
| [0012](0012-toolchain-pins.md) | Exact toolchain pins | accepted |
| [0013](0013-test-strategy.md) | Test strategy: real PostgreSQL, isolated schemas, three Vitest projects | accepted |
| [0014](0014-pluggable-mailer.md) | Pluggable mailer | accepted |
| [0015](0015-soft-delete-and-revisions.md) | Soft delete and a revision log | accepted |
| [0016](0016-calendar-day-grid-read-model.md) | /calendar day-grid read model | accepted |
| [0017](0017-external-mcp-surface.md) | External MCP surface (OAuth resource model) | accepted |
| [0018](0018-credit-card-repayments.md) | Credit card purchases and repayments | proposed |
| [0019](0019-derived-budget-allowance.md) | Derived budget allowance (BUD-01 rollover and annual) | accepted |

**Amended 2026-12-11:** [0009](0009-feature-folders-and-service-layer.md) appendix — testing seam (signatures unchanged; connection substitution); [0013](0013-test-strategy.md) — the `vi.mock` idiom binding server tests to the harness pool (task 1.7).

**Amended 2026-12-11 (Phase 4):** [0006](0006-calendar-dates-and-temporal.md) — date-fns owns calendar-day arithmetic inside `src/lib/dates.ts` (internals only; Temporal keeps `todayIn`); [0012](0012-toolchain-pins.md) — dependency freeze lifted: prefer well-tested packages, still pinned EXACT, core-stack swaps still need owner sign-off (first adopters: focus-trap-react@12.0.4, date-fns@4.4.0, react-day-picker@10.0.2).

**Open decisions (made later, each gets an ADR):** deployment provider and database host (Phase 9), email provider (Phase 9), Drizzle v1 upgrade (when `latest` changes).
