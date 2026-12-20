# Reviewing historical card payments

Use this operator command for a single user's historical **principal-only** repayments.
A category or note match is a suggestion. Verify the payment and destination against the
issuer. Leave ambiguous entries, purchases, fees, interest, mixed bills and recurring
entries untouched. This command never creates a card or infers an opening balance.

## Release requirements

Run the current operator CLI against a database with migrations 0012–0014 and preview with
an active owned card. Before enabling writes, deploy compatible reports, clients, workers
and MCP. Rehearse on a disposable copy and verify a recoverable database backup. Keep the
write flag off elsewhere.

The repair accepts unassigned legacy expenses. Use it for confirmed principal-only bill
payments before assigning payment methods to ordinary purchases. The web app and MCP
payment-method editors handle the purchase assignments.

MCP clients with `cards:read` and `transactions:edit` can use
`preview_transaction_payment_repair` and `apply_transaction_payment_repair` in place of
the operator commands. Applying a preview through MCP requires both `MCP_WRITES_ENABLED`
and `CARD_REPAYMENT_WRITES_ENABLED`.

Use Node 26 and a trusted operator shell with the intended database configuration.
Check the target before running. Keep files outside the repository in a private directory.
Output files contain financial details and are created with owner-only permissions.
The command refuses to overwrite a file.

## Review and apply

1. Scan one calendar month. The scan reads active manual expenses and writes suggestions
   with transaction IDs, dates, amounts and category IDs. It omits notes.

   ```sh
   umask 077
   work=$(mktemp -d)
   pnpm db:repair-payments scan "$USER_ID" 2026-12 "$work/draft.json"
   ```

2. Save a copy as `selected.json` in that directory. Remove the top-level `review`
   field and all unconfirmed items. For each remaining item fill in the owned `cardId`
   and integer `expectedCardRevision`. Keep the generated `revisionId` and original
   `expectedUpdatedAt`. Use batches of 1–50 distinct transactions.

   ```sh
   pnpm db:repair-payments preview "$work/selected.json" "$work/apply.json"
   ```

3. Review each ID, amount, date, destination, category and change in spending, recorded
   cash outflow and debt. A payment before the opening date leaves debt unchanged.
   The amount owed at opening must already account for earlier activity.

4. Only after rollout and review, run the following command. Reuse the same file for
   retries. An ineligible or stale row rolls back the entire batch.

   ```sh
   CARD_REPAYMENT_WRITES_ENABLED=true pnpm db:repair-payments apply "$work/apply.json" --confirm
   ```

5. Check each card at the same cutoff as the issuer, compare spending and cash flow
   against the preview and verify the revision history. Keep the original selection
   securely for undo. Never commit a review file.

## Undo

Copy the original selection, retaining only the rows to reverse with their original
revision IDs. Generate a separate preview, inspect the reversed changes, then confirm.
A later edit or card revision blocks automatic undo and requires fresh review.

```sh
pnpm db:repair-payments preview-undo "$work/selected.json" "$work/undo.json"
CARD_REPAYMENT_WRITES_ENABLED=true pnpm db:repair-payments undo "$work/undo.json" --confirm
```
