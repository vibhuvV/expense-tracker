# ADR-0001 · Use TanStack Start

_Status: accepted (2026-12-11)_

## Context
A solo-built, long-lived finance app maintained by one owner with AI sub-agents; one TypeScript codebase for UI and server.

## Decision
TanStack Start 1.x (stable): file routes, server functions, SSR, TanStack Query and TanStack Form.

## Why
One language and one typecheck from form to database. Server-function inputs and Zod schemas are shared, so there is no API client to generate or keep in sync, and there is one deployable and one CI pipeline. Checked against the docs on 2026-12-11: Start is stable (1.170.x), ships `createCsrfMiddleware` and global function middleware, and Better Auth documents an official integration.

## Alternatives rejected
- Separate React SPA + API (Hono, Express): more glue (OpenAPI, codegen, CORS, two deploys) with no benefit until a public API or mobile app exists.
- Next.js: heavier mental model (server actions vs. route handlers vs. caching rules); routing is less type-safe.

## Consequences
- Start's test-runner support is experimental, so services stay framework-free and run under plain Vitest (ADR-0013).
- 1.x minors can contain breaking changes, so versions are pinned exactly (ADR-0012).
- The service layer is framework-agnostic and could sit behind Hono later if a split is ever needed.
