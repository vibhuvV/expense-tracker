/**
 * Canonical argument digest for the MCP exactly-once ledger (plan step 3).
 * The stored digest pins WHAT the caller asked for, so reuse of a requestId
 * with different arguments is a conflict instead of a silent duplicate.
 *
 * Canonicalization: object keys are sorted RECURSIVELY, so the same
 * arguments arriving in a different key order hash identically; array order
 * is preserved (['a','b'] ≠ ['b','a'] — different tags are different
 * arguments). Values are JSON.stringify output (strings keep their exact
 * raw spelling — the amount is hashed as sent, never parsed first).
 */
import { createHash } from 'node:crypto'

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    return `{${entries.join(',')}}`
  }
  return value === undefined ? 'null' : JSON.stringify(value)
}

/** sha-256 hex of the canonical JSON — exactly 64 lowercase hex chars. */
export function argsDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}
