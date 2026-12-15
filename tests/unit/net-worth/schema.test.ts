/**
 * Net-worth contract edges (task 7.3): the boundary layer no other unit file
 * covers. Pins the signed-balance input grammar around parseSignedBalance
 * (sign placement, ₹ symbol side, thousands grouping, the TRUE 13-rupee-digit
 * ceiling — see the boundary test), the save-snapshots payload shape (no
 * empty list, no currency field — the account carries the currency), the
 * as-of-date calendar check, and the query bounds (months 1–120, limit 1–200).
 */
import { describe, expect, test } from 'vitest'

import {
  balanceEntryInput,
  saveSnapshotsInput,
  seriesQueryInput,
  snapshotsListInput,
} from '../../../src/features/net-worth/schema'

function issueOf(result: {
  success: boolean
  error?: { issues: ReadonlyArray<{ message: string }> }
}): string {
  return result.error?.issues[0]?.message ?? ''
}

describe('balanceEntryInput: the signed string grammar', () => {
  test('accepted shapes transform once to integer paise', () => {
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '750',
      }).balance,
    ).toBe(75_000)
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '  750 ',
      }).balance,
    ).toBe(75_000)
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '₹ 2,500',
      }).balance,
    ).toBe(250_000)
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '2,500₹',
      }).balance,
    ).toBe(250_000)
    // Western and Indian thousands grouping are both recognised.
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '1,250,000',
      }).balance,
    ).toBe(125_000_000)
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '12,50,000',
      }).balance,
    ).toBe(125_000_000)
    // Sign placement: the ONLY accepted minus is the leading one.
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '-1,250.50',
      }).balance,
    ).toBe(-125_050)
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: '+1,250.50',
      }).balance,
    ).toBe(125_050)
    expect(
      balanceEntryInput.parse({ accountId: crypto.randomUUID(), balance: '-0' })
        .balance,
    ).toBe(0)
  })

  test('a minus after the ₹ symbol is a sign rejection, not a negative', () => {
    // '₹-1.5': parseSignedBalance sees no leading '-', parseAmount hits '-'.
    const parsed = balanceEntryInput.safeParse({
      accountId: crypto.randomUUID(),
      balance: '₹-1.5',
    })
    expect(parsed.success).toBe(false)
    expect(issueOf(parsed)).toBe(
      'Use a leading minus only for a negative balance, not an inner one.',
    )
  })

  test('₹ then a malformed group is a format rejection', () => {
    // '-₹1,5': the sign strips, but '1,5' is not a grouping this app accepts.
    const parsed = balanceEntryInput.safeParse({
      accountId: crypto.randomUUID(),
      balance: '-₹1,5',
    })
    expect(parsed.success).toBe(false)
    expect(issueOf(parsed)).toBe('Enter a number, like 1,250.50 or -1,250.50.')
  })

  test('the ceiling is 13 rupee digits: ±9,999,999,999,999.99 in, one digit more out', () => {
    // The binding constraint is parseAmount's digit-length rule, NOT
    // MAX_AMOUNT_MINOR (9e15 paise is unreachable from string input): 13
    // rupee digits → 999,999,999,999,999 paise, exactly representable.
    const max = '9999999999999.99' // 13 nines . 99 → 999999999999999 paise
    expect(
      balanceEntryInput.parse({ accountId: crypto.randomUUID(), balance: max })
        .balance,
    ).toBe(999_999_999_999_999)
    expect(
      balanceEntryInput.parse({
        accountId: crypto.randomUUID(),
        balance: `-${max}`,
      }).balance,
    ).toBe(-999_999_999_999_999)
    // 14 rupee digits (1e13 rupees = 1e15 paise, still below 9e15) are
    // refused — the conservative exactness rule, pinned as the contract.
    const beyond = balanceEntryInput.safeParse({
      accountId: crypto.randomUUID(),
      balance: '10000000000000',
    })
    expect(beyond.success).toBe(false)
    expect(issueOf(beyond)).toBe('That balance is too large.')
    const beyondNegative = balanceEntryInput.safeParse({
      accountId: crypto.randomUUID(),
      balance: '-10000000000000',
    })
    expect(beyondNegative.success).toBe(false)
    expect(issueOf(beyondNegative)).toBe('That balance is too large.')
  })

  test('rejection messages carry the parse reason (decimals, empty)', () => {
    const decimals = balanceEntryInput.safeParse({
      accountId: crypto.randomUUID(),
      balance: '1.234',
    })
    expect(issueOf(decimals)).toBe('Use at most 2 decimals.')
    const empty = balanceEntryInput.safeParse({
      accountId: crypto.randomUUID(),
      balance: '   ',
    })
    expect(issueOf(empty)).toBe('Enter a balance.')
  })

  test('a non-uuid accountId cannot even reach the service', () => {
    const parsed = balanceEntryInput.safeParse({
      accountId: 'not-a-uuid',
      balance: '100',
    })
    expect(parsed.success).toBe(false)
  })
})

describe('saveSnapshotsInput: payload shape', () => {
  const accountId = crypto.randomUUID()

  test('an empty balances list is refused', () => {
    const parsed = saveSnapshotsInput.safeParse({ balances: [] })
    expect(parsed.success).toBe(false)
    expect(issueOf(parsed)).toBe('Enter at least one balance.')
  })

  test('balances is required', () => {
    expect(saveSnapshotsInput.safeParse({}).success).toBe(false)
  })

  test('the balance carries NO currency field — strict payload refuses it', () => {
    // The snapshot always takes the ACCOUNT's currency (ADR-0005); client
    // input cannot smuggle one in.
    const parsed = saveSnapshotsInput.safeParse({
      balances: [{ accountId, balance: '100', currency: 'USD' }],
    })
    expect(parsed.success).toBe(false)
  })

  test('an unknown extra key anywhere is refused (strictObject)', () => {
    expect(
      saveSnapshotsInput.safeParse({
        asOfDate: '2026-06-15',
        balances: [{ accountId, balance: '100' }],
        extra: 1,
      }).success,
    ).toBe(false)
  })

  test('a real calendar day only: 2026-02-30 refused, month 13 refused', () => {
    expect(
      saveSnapshotsInput.safeParse({
        asOfDate: '2026-02-30',
        balances: [{ accountId, balance: '100' }],
      }).success,
    ).toBe(false)
    expect(
      saveSnapshotsInput.safeParse({
        asOfDate: '2026-13-01',
        balances: [{ accountId, balance: '100' }],
      }).success,
    ).toBe(false)
    expect(
      saveSnapshotsInput.safeParse({
        asOfDate: '2026-06-15',
        balances: [{ accountId, balance: '100' }],
      }).success,
    ).toBe(true)
  })
})

describe('query bounds', () => {
  test('series months: 0 and 121 refused, 1 / 120 / omitted accepted', () => {
    expect(seriesQueryInput.safeParse({ months: 0 }).success).toBe(false)
    expect(seriesQueryInput.safeParse({ months: 121 }).success).toBe(false)
    expect(seriesQueryInput.safeParse({ months: 1 }).success).toBe(true)
    expect(seriesQueryInput.safeParse({ months: 120 }).success).toBe(true)
    expect(seriesQueryInput.safeParse({}).success).toBe(true)
  })

  test('snapshots limit: 0 and 201 refused, 1 / 200 / omitted accepted', () => {
    expect(snapshotsListInput.safeParse({ limit: 0 }).success).toBe(false)
    expect(snapshotsListInput.safeParse({ limit: 201 }).success).toBe(false)
    expect(snapshotsListInput.safeParse({ limit: 1 }).success).toBe(true)
    expect(snapshotsListInput.safeParse({ limit: 200 }).success).toBe(true)
    expect(snapshotsListInput.safeParse({}).success).toBe(true)
  })
})
