# ADR-0018 · Credit card purchases and repayments

_Status — proposed (2026-12-20)_

## Context

Counting purchases and bill payments as expenses double-counts spending. A dated opening amount lets users track debt without entering earlier purchases.

## Decision

Store owned payment cards independently of manual Net Worth accounts, with a name, currency, signed opening amount in minor units, opening day and archive metadata. Optional issuer, nickname, last four digits, credit limit, statement day and due day support setup. Accept structured fields only and reject full card numbers, credentials and raw statements. Cash & Bank is a built-in source with no balance.

| Transaction kind | `paymentMethod` | `cardId` | Category | `isRefund` |
| --- | --- | --- | --- | --- |
| Income | `cash_bank` | Absent | Required | False |
| Cash & Bank expense | `cash_bank` | Absent | Required | False |
| Card expense | `card` | Owned card | Required | True for refunds only |
| Repayment transfer | `cash_bank` | Owned destination card | Absent | False |
| Existing expense with unknown method | `null` | Absent | Required | False |

## Why and alternatives

Use one row per repayment and positive amounts for all transaction kinds. Reports subtract card refunds from spending and card debt, and subtract repayments from recorded cash flow and card debt. A paired-entry ledger would require general accounts and a Cash & Bank balance.

## Consequences

Validate the variants at service and database boundaries with a composite card and user foreign key. New ordinary entries default to Cash & Bank. Unrelated edits preserve unknown methods, and recurring occurrences carry their rule's method and card. Deploy storage and compatible readers with writes disabled, then enable entry and MCP writes before offering individually reviewed historical conversions. See the [credit card implementation plan](../CREDIT_CARD_IMPLEMENTATION_PLAN.md).
