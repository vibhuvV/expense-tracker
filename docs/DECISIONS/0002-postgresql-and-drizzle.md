# ADR-0002 · PostgreSQL with Drizzle ORM and generated SQL migrations

_Status: accepted (2026-12-11)_

## Context
Relational data that needs constraints (ownership, uniqueness) and aggregate reporting (sum by month and category), hosted on managed platforms later.

## Decision
PostgreSQL 18 (Docker Compose locally) + Drizzle ORM 0.45.x. Schema is written in TypeScript; `drizzle-kit generate` produces SQL migrations that are reviewed, committed and applied with `pnpm db:migrate`. The runner uses Drizzle's journal and ledger and commits each file separately with its ledger row. This lets PostgreSQL commit an enum addition before a later migration uses the value. Code-first with migration files (Drizzle's option 3).

## Why
SQL is the right tool for "sum by month and category", and database constraints are the last line of defence for money data. Drizzle is a thin layer over SQL you can read, with no query engine binary.

## Alternatives rejected
- SQLite: fine for one user, but weaker concurrency and `ALTER` support, and not what managed hosting offers.
- Prisma: heavier runtime and a migrations engine binary.
- Kysely or raw SQL: more boilerplate for a learner; no schema-to-type link.

## Consequences
- Drizzle `latest` is 0.45.x while v1 is a release candidate and the website documents v1 syntax. We write v0 syntax (the column name is an argument) and let typecheck catch mistakes.
- Upgrading to v1 is a deliberate task once it becomes `latest` (tracked in the backlog).
- Tests need a real PostgreSQL (ADR-0013).
