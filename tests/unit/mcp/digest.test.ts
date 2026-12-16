/**
 * The MCP exactly-once digest (plan step 3): pure functions over the
 * validated tool arguments. Canonicalization must make the digest
 * key-ORDER-insensitive (the same arguments arriving as different JSON
 * key orders hash identically) while keeping ARRAY order significant
 * (['a','b'] and ['b','a'] are different tag sets — different arguments).
 */
import { describe, expect, test } from 'vitest'

import { addTransactionInput } from '../../../src/features/mcp/schema'
import {
  argsDigest,
  canonicalJson,
} from '../../../src/features/mcp/server/digest'

const REQUEST_ID = '7e6c3c58-b0d5-4d0f-9f3e-2b6f9b1c5a01'

describe('canonicalJson', () => {
  test('reorders object keys into a stable form', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }))
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
  })

  test('sorts keys recursively in nested objects', () => {
    const left = { outer: { z: 1, a: 2 }, mid: { y: [3, { c: 4, b: 5 }] } }
    const right = { mid: { y: [3, { b: 5, c: 4 }] }, outer: { a: 2, z: 1 } }
    expect(canonicalJson(left)).toBe(canonicalJson(right))
  })

  test('keeps array order significant', () => {
    expect(canonicalJson(['a', 'b'])).not.toBe(canonicalJson(['b', 'a']))
  })

  test('keeps raw string spellings (never parses numbers)', () => {
    expect(canonicalJson({ amount: '450.50' })).toBe('{"amount":"450.50"}')
    expect(canonicalJson({ amount: '450.5' })).not.toBe(
      canonicalJson({ amount: '450.50' }),
    )
  })

  test('handles null, booleans and unicode stably', () => {
    expect(canonicalJson(null)).toBe('null')
    expect(canonicalJson({ a: null, b: true, c: 'groceries 🥕' })).toBe(
      '{"a":null,"b":true,"c":"groceries 🥕"}',
    )
  })
})

describe('argsDigest', () => {
  const VALID = {
    kind: 'expense',
    amount: '450.50',
    category: 'Groceries',
    date: 'yesterday',
    notes: 'wait for salary',
    tags: ['Lunch', 'work'],
    requestId: REQUEST_ID,
  }

  test('same arguments in different key order produce the SAME digest', () => {
    const a = argsDigest(VALID)
    const b = argsDigest({
      requestId: REQUEST_ID,
      tags: ['Lunch', 'work'],
      notes: 'wait for salary',
      date: 'yesterday',
      category: 'Groceries',
      amount: '450.50',
      kind: 'expense',
    })
    expect(a).toBe(b)
  })

  test('the digest is over VALIDATED arguments (defaults filled, values trimmed)', () => {
    // Validation trims strings, so different spellings and key orders of
    // the same call digest identically — any content change still differs.
    const a = addTransactionInput.parse(VALID)
    const b = addTransactionInput.parse({
      requestId: REQUEST_ID,
      tags: [' Lunch ', 'work '],
      notes: '  wait for salary  ',
      date: 'yesterday',
      category: ' Groceries ',
      amount: '450.50',
      kind: 'expense',
    })
    expect(argsDigest(a)).toBe(argsDigest(b))
  })

  test('any argument change produces a different digest', () => {
    const base = argsDigest(VALID)
    expect(argsDigest({ ...VALID, amount: '450.51' })).not.toBe(base)
    expect(argsDigest({ ...VALID, date: 'today' })).not.toBe(base)
    expect(argsDigest({ ...VALID, tags: ['work', 'Lunch'] })).not.toBe(base)
    expect(argsDigest({ ...VALID, requestId: crypto.randomUUID() })).not.toBe(
      base,
    )
  })

  test('the digest is 64 lowercase hex characters (char(64) column)', () => {
    expect(argsDigest(VALID)).toMatch(/^[0-9a-f]{64}$/)
  })
})
