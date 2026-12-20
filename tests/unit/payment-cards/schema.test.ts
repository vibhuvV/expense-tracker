import { describe, expect, test } from 'vitest'

import {
  createPaymentCardInput,
  updatePaymentCardInput,
} from '../../../src/features/payment-cards/schema'

const setup = {
  name: 'Personal card',
  openingDate: '2026-12-01',
  openingAmount: '0',
}
const revision = {
  id: '5fd03153-62dc-4d84-8d31-18ef3906c732',
  expectedRevision: 1,
}

describe('createPaymentCardInput', () => {
  test('requires an explicit opening date and signed amount, defaulting to INR', () => {
    expect(createPaymentCardInput.parse(setup)).toEqual({
      ...setup,
      openingAmount: 0,
      currency: 'INR',
    })
    for (const field of ['name', 'openingDate', 'openingAmount']) {
      expect(
        createPaymentCardInput.safeParse({ ...setup, [field]: undefined })
          .success,
      ).toBe(false)
    }
  })

  test('normalizes labels and parses money while preserving the last four as text', () => {
    expect(
      createPaymentCardInput.parse({
        ...setup,
        name: '  Personal 0007 ',
        issuer: ' Bank ',
        nickname: ' Team 12-34 ',
        lastFour: '0007',
        openingAmount: '-₹1,250.50',
        creditLimit: '₹20,000.25',
        statementDay: 31,
        dueDay: 1,
      }),
    ).toEqual({
      name: 'Personal 0007',
      issuer: 'Bank',
      nickname: 'Team 12-34',
      lastFour: '0007',
      openingDate: setup.openingDate,
      openingAmount: -125_050,
      creditLimit: 2_000_025,
      statementDay: 31,
      dueDay: 1,
      currency: 'INR',
    })
  })

  test.each([
    ['name', '  '],
    ['name', 'PIN: 1234'],
    ['nickname', 'card cvv 123'],
    ['issuer', 'Password=secret'],
    ['name', 'A'.repeat(61)],
    ['name', 'Card 123 45'],
    ['name', 'Card １２３４ ５６７８ ９０１２ ３４５６'],
    ['issuer', ' Bank 1 '],
    ['issuer', 'Bank १'],
    ['issuer', 'Bank\u0000'],
    ['nickname', 'card\u007f'],
    ['nickname', '\tCard'],
    ['nickname', 'Business 1234 5678 9012 3456'],
    ['lastFour', 7],
    ['lastFour', '007'],
    ['lastFour', '0007\n'],
    ['lastFour', '00007'],
    ['lastFour', '０００７'],
    ['openingDate', '0000-01-01'],
    ['openingDate', '2026-02-29'],
    ['openingDate', '2026-12-01T00:00:00Z'],
    ['openingAmount', ''],
    ['openingAmount', 500],
    ['openingAmount', '1.001'],
    ['creditLimit', '0'],
    ['creditLimit', '-1'],
    ['creditLimit', 500],
    ['currency', 'USD'],
    ['statementDay', 0],
    ['statementDay', 32],
    ['dueDay', 15.5],
    ['dueDay', '15'],
  ])('rejects an invalid %s (%s)', (field, value) => {
    expect(
      createPaymentCardInput.safeParse({ ...setup, [field]: value }).success,
    ).toBe(false)
  })
})

describe('updatePaymentCardInput', () => {
  test('accepts a partial correction with the expected revision', () => {
    expect(updatePaymentCardInput.parse({ ...revision, dueDay: 8 })).toEqual({
      ...revision,
      dueDay: 8,
    })
    expect(
      updatePaymentCardInput.parse({ ...revision, openingAmount: '0' }),
    ).toEqual({
      ...revision,
      openingAmount: 0,
    })
  })

  test('accepts null to clear optional metadata', () => {
    const changes = {
      ...revision,
      issuer: null,
      nickname: null,
      lastFour: null,
      creditLimit: null,
      statementDay: null,
      dueDay: null,
    }
    expect(updatePaymentCardInput.parse(changes)).toEqual(changes)
  })

  test.each([
    {},
    { dueDay: undefined },
    { id: 'invalid', dueDay: 1 },
    { expectedRevision: undefined, dueDay: 1 },
    { expectedRevision: 0, dueDay: 1 },
    { expectedRevision: 1.5, dueDay: 1 },
    { expectedRevision: '1', dueDay: 1 },
    { expectedRevision: 2_147_483_648, dueDay: 1 },
    { openingAmount: null },
    { openingDate: null },
    { name: null },
    { nickname: 'PIN: 0000' },
    { name: 'Card 12345' },
    { currency: 'INR', dueDay: 1 },
  ])('rejects invalid changes %j', (changes) => {
    expect(
      updatePaymentCardInput.safeParse({ ...revision, ...changes }).success,
    ).toBe(false)
  })
})

test.each(['cardNumber', 'pin', 'cvv', 'password', 'statement', 'userId'])(
  'rejects %s as an unrecognized field on create and update',
  (field) => {
    expect(
      createPaymentCardInput.safeParse({ ...setup, [field]: 'example' })
        .success,
    ).toBe(false)
    expect(
      updatePaymentCardInput.safeParse({
        ...revision,
        dueDay: 1,
        [field]: 'example',
      }).success,
    ).toBe(false)
  },
)
