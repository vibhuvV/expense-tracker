import { paymentReview } from '../../../src/features/transactions/payment-review'
import { expect, test } from 'vitest'
import {
  isPaymentCandidate,
  repairCommand,
  repairManifest,
} from '../../../src/features/transactions/repair-schema'

const item = {
  cardId: crypto.randomUUID(),
  transactionId: crypto.randomUUID(),
  revisionId: crypto.randomUUID(),
  expectedUpdatedAt: '2026-12-01T12:34:56.789Z',
  expectedCardRevision: 1,
}

test('suggests by category or notes only', () => {
  expect(isPaymentCandidate('Credit card', null)).toBe(true)
  expect(isPaymentCandidate('Other', 'CC bill')).toBe(true)
  expect(isPaymentCandidate('Other', 'account transfer')).toBe(false)
})

test('requires explicit actions and confirmation for both writes', () => {
  for (const mode of ['apply', 'undo']) {
    expect(repairCommand.safeParse([mode, 'file']).success).toBe(false)
    expect(repairCommand.safeParse([mode, 'file', '--confirm']).success).toBe(
      true,
    )
  }
  expect(
    repairCommand.safeParse(['scan', 'user', '2026-13', 'file']).success,
  ).toBe(false)
  expect(repairCommand.safeParse(['preview', 'input', 'output']).success).toBe(
    true,
  )
})

test('requires unique, individually assigned payments and rejects the scan draft', () => {
  const manifest = { userId: 'user', items: [item] }
  expect(repairManifest.parse(manifest)).toEqual(manifest)
  expect(repairManifest.safeParse({ ...manifest, review: [] }).success).toBe(
    false,
  )
  for (const items of [
    [],
    [{ ...item, cardId: null }],
    [item, { ...item, revisionId: crypto.randomUUID() }],
    [item, { ...item, transactionId: crypto.randomUUID() }],
  ]) {
    expect(repairManifest.safeParse({ ...manifest, items }).success).toBe(false)
  }
})

test('undo needs an applied payment and reverses the reviewed changes', () => {
  const row = {
    transactionId: item.transactionId,
    cardId: item.cardId,
    categoryId: crypto.randomUUID(),
    date: '2026-12-03',
    currency: 'INR',
    amountMinor: 20001,
    status: 'ready' as const,
    beforeOpening: false,
  }
  const applied = { ...row, status: 'applied' as const }
  const undone = { ...row, status: 'undone' as const }
  const forward = paymentReview([row], 'apply')
  const reverse = paymentReview([applied], 'undo')
  expect(forward[0]?.action).toBe('apply')
  expect(reverse[0]?.action).toBe('undo')
  expect(forward[0]?.spendingChange).toBe(reverse[0]?.recordedCashOutflowChange)
  expect(reverse[0]?.debtChange).toBe(forward[0]?.amount)
  expect(reverse[0]?.debtChange).not.toBe(forward[0]?.debtChange)
  expect(paymentReview([applied], 'apply', true)).toEqual(forward)
  expect(paymentReview([undone], 'undo', true)).toEqual(reverse)
  expect(() => paymentReview([row], 'undo')).toThrow()
  expect(() => paymentReview([undone], 'apply', true)).toThrow()
})
