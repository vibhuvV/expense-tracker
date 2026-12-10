# ADR-0013 · Test strategy: real PostgreSQL, isolated schemas, three Vitest projects

_Status: accepted (2026-12-11)_

## Context
Money, dates and authorization must be proven, not assumed. Several agents may run tests at the same time.

## Decision
Vitest with three projects: `unit` (pure logic, node), `server` (services and repositories against a real PostgreSQL, node), `client` (components in a browser through the Playwright provider). Playwright covers three end-to-end flows. Each test process gets its own PostgreSQL schema through `search_path`.

## Why
A real PostgreSQL catches constraint and SQL mistakes that mocks never will. A schema per process removes the main source of flaky collisions between concurrent agents.

## Alternatives rejected
- PGlite in memory: fast, but not the real engine (collation and DDL differences) and another driver to keep in sync.
- Mocking Drizzle: tests the mock, not the query.

## Consequences
- Docker must be running to run tests.
- TanStack Start's test-runner support is experimental, so services import no framework code and run under a plain Vitest project.
- TDD is used for the recurring engine, budgets, insight rules, money and dates.
- Every service test file includes a two-user ownership block (ADR-0004).
