import { AppError } from '../../lib/errors'
import { formatMoney } from '../../lib/money'
import type { repairPayments } from './server/repair'

export function paymentReview(
  rows: Awaited<ReturnType<typeof repairPayments>>,
  action: 'apply' | 'undo',
  retry = false,
) {
  return rows.map(({ amountMinor, currency, status, ...row }) => {
    const undo = action === 'undo'
    const expected = undo ? 'applied' : 'ready'
    if (
      status !== expected &&
      !(retry && status === (undo ? 'undone' : 'applied'))
    ) {
      throw new AppError(
        'CONFLICT',
        'The selected payment is ineligible for this action.',
      )
    }
    const change = undo ? amountMinor : -amountMinor
    return {
      ...row,
      action,
      amount: formatMoney(amountMinor, currency),
      spendingChange: formatMoney(change, currency),
      recordedCashOutflowChange: formatMoney(-change, currency),
      debtChange: formatMoney(row.beforeOpening ? 0 : change, currency),
    }
  })
}
