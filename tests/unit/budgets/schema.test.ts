/**
 * The budgets input contracts (BUD-01, task 4.4): the setBudget input's
 * period fields parse through the same amount pipeline as `amount`, except
 * that an OPENING CARRY may be zero; the cap takes an amount string or an
 * explicit null (clear it); unknown keys are refused (strictObject) and the
 * row-id input moved here from server/validation.ts still parses the same.
 */
import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import {
  budgetIdInput,
  setBudgetInput,
} from '../../../src/features/budgets/schema'

const CATEGORY = crypto.randomUUID()

function fieldErrorsOf(data: unknown): Record<string, string> {
  const result = setBudgetInput.safeParse(data)
  expect(result.success).toBe(false)
  const { fieldErrors } = z.flattenError(result.error!)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  return first
}

describe('setBudgetInput: the period fields (BUD-01)', () => {
  test('the minimal input parses unchanged, with every period field optional', () => {
    const result = setBudgetInput.safeParse({
      categoryId: CATEGORY,
      amount: '5,000',
    })
    expect(result.success).toBe(true)
    expect(result.success && result.data).toEqual({
      categoryId: CATEGORY,
      amount: 500_000,
    })
  })

  test('periodKind, openingCarry (zero allowed) and carryCap parse to paise', () => {
    const result = setBudgetInput.safeParse({
      categoryId: CATEGORY,
      amount: '5,000',
      periodKind: 'rollover',
      openingCarry: '0',
      carryCap: '2,000',
    })
    expect(result.success).toBe(true)
    expect(result.success && result.data).toEqual({
      categoryId: CATEGORY,
      amount: 500_000,
      periodKind: 'rollover',
      openingCarry: 0,
      carryCap: 200_000,
    })
  })

  test('an opening carry accepts zero in every shape and parses paise', () => {
    for (const raw of ['0', '0.00', '0.0']) {
      const result = setBudgetInput.safeParse({
        categoryId: CATEGORY,
        amount: '1',
        openingCarry: raw,
      })
      expect(result.success, raw).toBe(true)
      expect(result.success && result.data.openingCarry).toBe(0)
    }
    const paise = setBudgetInput.safeParse({
      categoryId: CATEGORY,
      amount: '1',
      openingCarry: '1,000.50',
    })
    expect(paise.success && paise.data.openingCarry).toBe(100_050)
  })

  test('openingCarry keeps the amount pipeline\u2019s field messages', () => {
    expect(
      fieldErrorsOf({ categoryId: CATEGORY, amount: '1', openingCarry: '' }),
    ).toEqual({ openingCarry: 'Enter an amount.' })
    expect(
      fieldErrorsOf({ categoryId: CATEGORY, amount: '1', openingCarry: '-5' }),
    ).toEqual({ openingCarry: 'The amount must be positive.' })
    expect(
      fieldErrorsOf({
        categoryId: CATEGORY,
        amount: '1',
        openingCarry: '10.001',
      }),
    ).toEqual({ openingCarry: 'Use at most 2 decimals.' })
    expect(
      fieldErrorsOf({
        categoryId: CATEGORY,
        amount: '1',
        openingCarry: '9999999999999999',
      }),
    ).toEqual({ openingCarry: 'That amount is too large.' })
  })

  test('the budget amount itself still refuses zero', () => {
    expect(fieldErrorsOf({ categoryId: CATEGORY, amount: '0' })).toEqual({
      amount: 'Enter an amount greater than zero.',
    })
  })

  test('carryCap takes a string or an explicit null, never zero or a number', () => {
    const cleared = setBudgetInput.safeParse({
      categoryId: CATEGORY,
      amount: '1',
      carryCap: null,
    })
    expect(cleared.success).toBe(true)
    expect(cleared.success && cleared.data.carryCap).toBeNull()

    expect(
      fieldErrorsOf({ categoryId: CATEGORY, amount: '1', carryCap: '0' }),
    ).toEqual({ carryCap: 'Enter an amount greater than zero.' })
    expect(
      fieldErrorsOf({ categoryId: CATEGORY, amount: '1', carryCap: 500 }),
    ).toHaveProperty('carryCap')
  })

  test('an unknown period kind and unknown keys are refused (strictObject)', () => {
    expect(
      fieldErrorsOf({
        categoryId: CATEGORY,
        amount: '1',
        periodKind: 'weekly',
      }),
    ).toHaveProperty('periodKind')
    const unknown = setBudgetInput.safeParse({
      categoryId: CATEGORY,
      amount: '1',
      rollover: true,
    })
    expect(unknown.success).toBe(false)
  })
})

describe('budgetIdInput (moved from server/validation.ts)', () => {
  test('parses one row id and refuses anything else', () => {
    const id = crypto.randomUUID()
    expect(budgetIdInput.parse({ id })).toEqual({ id })
    expect(budgetIdInput.safeParse({ id: 'not-a-uuid' }).success).toBe(false)
    expect(budgetIdInput.safeParse({}).success).toBe(false)
  })
})
