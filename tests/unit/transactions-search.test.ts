/**
 * The LIKE-escape helper behind AC12.3 (task 8.1): the search term's
 * wildcards are TEXT, never patterns, in every scope the repo searches.
 * Pure logic — no database.
 */
import { describe, expect, test } from 'vitest'

import { escapeLikePattern, likeContains } from '../../src/lib/like'

describe('escapeLikePattern', () => {
  test.each([
    { in: 'swiggy', out: 'swiggy' },
    { in: '50%', out: '50\\%' },
    { in: 'off_a', out: 'off\\_a' },
    { in: 'a\\b', out: 'a\\\\b' },
    { in: '%_\\', out: '\\%\\_\\\\' },
    { in: 'a%b_c\\d', out: 'a\\%b\\_c\\\\d' },
    { in: '', out: '' },
  ])('escapes $in to $out', ({ in: raw, out }) => {
    expect(escapeLikePattern(raw)).toBe(out)
  })

  test('escaping is idempotent-safe by construction: \\ is doubled first', () => {
    // '50\\%' (a literal backslash before a percent) must not leave the
    // percent wildcard-active after the backslash step ran first.
    expect(escapeLikePattern('50\\%')).toBe('50\\\\\\%')
  })
})

describe('likeContains', () => {
  test('wraps the escaped literal in contains-wildcards', () => {
    expect(likeContains('swiggy')).toBe('%swiggy%')
    expect(likeContains('50%')).toBe('%50\\%%')
    expect(likeContains('a_b')).toBe('%a\\_b%')
  })
})
