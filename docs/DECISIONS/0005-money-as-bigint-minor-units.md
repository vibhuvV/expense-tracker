# ADR-0005 · Money as integer minor units in `bigint`

_Status: accepted (2026-12-11)_

## Context
Binary floating point cannot represent 0.1 exactly. Balances can exceed ₹2.14 crore, which is the largest value a 32-bit integer can hold in paise.

## Decision
Amounts are integer minor units (paise) stored as PostgreSQL `bigint`, each next to a `currency char(3)` column. In TypeScript an amount is a plain `number` (Drizzle `mode: 'number'`), always checked to be a safe integer.

## Why
Integer arithmetic is exact, there is one representation end to end, and no decimal library is needed.

## Alternatives rejected
- `integer`: overflows at ₹2,14,74,836.47, too small for property values.
- `numeric` in rupees: exact in SQL but arrives in JavaScript as strings, forcing float parsing or a decimal library into every calculation.
- JavaScript `bigint` values: not JSON-serialisable across server functions.

## Consequences
- Input is parsed only with `parseAmount()` (string to paise; rejects more than two decimals); output is formatted only with `formatMoney()` (integer math, Indian grouping, identical on server and client).
- SQL aggregates are cast (`sum(amount_minor)::bigint`) and checked with `Number.isSafeInteger`. Floats are allowed only for ratios and percentages.
- Multi-currency later means adding FX rates. Aggregates always `group by currency`.
