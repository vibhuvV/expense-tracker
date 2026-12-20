import { expect, test } from 'vitest'

import {
  createPaymentTransactionInput,
  createTransactionInput,
  updateTransactionInput,
} from '../../src/features/transactions/schema'

const amountAndDate = { amount: '1,000.05', date: '2026-12-01' }
const categoryId = crypto.randomUUID()
const cardId = crypto.randomUUID()
const expense = { ...amountAndDate, kind: 'expense', categoryId }
const purchase = { ...expense, paymentMethod: 'card', cardId }
const repayment = {
  ...amountAndDate,
  kind: 'transfer',
  paymentMethod: 'cash_bank',
  cardId,
}

test.each(['income', 'expense'])('new %s defaults to Cash & Bank', (kind) => {
  expect(
    createPaymentTransactionInput.parse({ ...expense, kind }),
  ).toMatchObject({
    paymentMethod: 'cash_bank',
    isRefund: false,
    amount: 100005,
  })
})

test('unrelated edits leave legacy payment methods untouched', () => {
  const edit = { id: crypto.randomUUID(), notes: 'updated' }
  expect(updateTransactionInput.parse(edit)).toEqual(edit)
})

test.each([false, true])(
  'card expenses keep positive amounts and category with isRefund=%s',
  (isRefund) => {
    expect(
      createPaymentTransactionInput.parse({ ...purchase, isRefund }),
    ).toMatchObject({
      isRefund,
      categoryId,
      cardId,
      amount: 100005,
    })
  },
)

test('repayment has one destination and no category', () => {
  expect(createPaymentTransactionInput.parse(repayment)).toEqual({
    ...repayment,
    amount: 100005,
    tags: [],
    isRefund: false,
  })
})

test.each([
  { ...expense, cardId },
  { ...expense, paymentMethod: 'card' },
  { ...expense, isRefund: true },
  { ...expense, paymentMethod: null },
  { ...purchase, kind: 'income' },
  { ...purchase, categoryId: undefined },
  { ...purchase, isRefund: true, amount: '-10' },
  { ...repayment, amount: '0' },
  { ...repayment, paymentMethod: undefined },
  { ...repayment, paymentMethod: 'card' },
  { ...repayment, cardId: undefined },
  { ...repayment, cardId: 'bad' },
  { ...repayment, categoryId },
  { ...repayment, isRefund: true },
])('rejects inconsistent payment fields %#', (input) => {
  expect(createPaymentTransactionInput.safeParse(input).success).toBe(false)
})

test('existing write boundary still rejects new variants', () => {
  for (const input of [purchase, { ...purchase, isRefund: true }, repayment]) {
    expect(createTransactionInput.safeParse(input).success).toBe(false)
  }
})
