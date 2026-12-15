/**
 * The net-worth feature's shared vocabulary (same pattern as recurring's and
 * goals' contracts): ONE tuple constant per enum, from which the Drizzle
 * pgEnum (src/db/schema/net-worth.ts) and the Zod contracts (schema.ts) both
 * derive their types.
 *
 * This module imports NOTHING, so the client-safe schema.ts can re-export the
 * unions without dragging server code into the browser bundle.
 */

/**
 * AC10.1: an account is an asset (money or things you own) or a liability
 * (money you owe). The type decides which side of net = assets − liabilities
 * the account's balances land on.
 */
export const ACCOUNT_TYPES = ['asset', 'liability'] as const
export type AccountType = (typeof ACCOUNT_TYPES)[number]

/**
 * AC10.1: what the account is. Purely descriptive (insights/health use the
 * TYPE, not the kind); loans and cards are the typical liabilities.
 */
export const ACCOUNT_KINDS = [
  'bank',
  'cash',
  'investments',
  'property',
  'loan',
  'card',
  'other',
] as const
export type AccountKind = (typeof ACCOUNT_KINDS)[number]
