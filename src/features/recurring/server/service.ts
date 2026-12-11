/**
 * Recurring service — business-rule seams other features may call
 * (Architecture §3: cross-feature access goes through the service, never a
 * repo). Task 4.4 grows the rules service here; today only the purge support
 * exists.
 */
import type { Scope } from '../../../db/owned'
import * as repo from './repo'
import type { TransactionWrite } from './repo'

/**
 * Clears a generated transaction's ledger link (finding 1, ADR-0007): the
 * transactions service's purge path calls this inside its own write
 * transaction so a generated transaction can be hard-deleted without
 * hitting the RESTRICT foreign key. The ledger row REMAINS — history stays
 * interpretable and the occurrence is never regenerated.
 */
export async function clearTransactionLink(
  scope: Scope,
  transactionId: string,
  tx: TransactionWrite,
): Promise<void> {
  await repo.clearTransactionLink(scope, transactionId, tx)
}
