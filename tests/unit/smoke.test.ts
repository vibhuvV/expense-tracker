/**
 * Proves the `unit` project itself runs (plan task 0.5: one smoke test per
 * project). Deliberately trivial.
 */
import { expect, test } from 'vitest'

test('the unit project executes pure JavaScript', () => {
  expect(1 + 1).toBe(2)
})
