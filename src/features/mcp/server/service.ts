/**
 * MCP transaction saving (docs/MCP_IMPLEMENTATION_PLAN.md step 3) — the
 * write path behind the `add_transaction` tool.
 *
 * BE-1 pins ONLY the signature; the body is BE-2's slice (category
 * resolution, idempotent replay table, createTransaction reuse, receipt
 * formatting). The stub is reachable only when MCP_WRITES_ENABLED=true —
 * with writes off the tool never reaches it — and answers with the app's
 * explicit 501 error so a premature enable cannot half-write anything.
 *
 * Layering: this service (business rules) → the transactions service and
 * the MCP request repo — never the database directly.
 */
import type { Scope } from '../../../db/owned'
import { NotImplementedError } from '../../../lib/errors'
import type { McpReceipt } from '../schema'

/**
 * Resolves the entry and saves it exactly once per `requestId`.
 *
 * @param scope - The caller's scope, built server-side from the verified
 *   access token's subject — never from tool input.
 * @param input - The already Zod-validated tool arguments
 *   (AddTransactionInput); `amount` arrives as the raw string and is parsed
 *   once, downstream, by the transactions feature.
 * @param now - Injected clock (tests time-travel).
 * @param timeZone - The linked user's IANA zone, for relative dates.
 * @param dateFormat - The linked user's display format, for the receipt.
 */
export async function saveMcpTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
  timeZone: string,
  dateFormat: string,
): Promise<McpReceipt> {
  void scope
  void input
  void now
  void timeZone
  void dateFormat
  throw new NotImplementedError(
    'Saving from ChatGPT is not enabled yet. Your entry was not saved.',
  )
}
