import {
  dayRevisionValue,
  HistoryDialog,
  moneyRevisionValue,
  timestampRevisionValue,
  type HistoryField,
} from '../../../components/history-panel'
import { useDateFormat } from '../../../hooks/use-date-format'
import { budgetRevisionsQuery } from '../client/queries'
import type { BudgetProgress } from '../schema'

/**
 * One budget row's edit history (AC14.2): an icon button on the budget
 * card opening the shared history dialog. The row id keys the revisions
 * (setBudget can create or restore rows — the id the card carries is the
 * effective row the server wrote revisions for). Amounts format from the
 * stored paise through the shared money helper; archivedAt is an instant.
 */
export function BudgetHistoryDialog({
  userId,
  budget,
}: {
  userId: string
  budget: BudgetProgress
}) {
  const style = useDateFormat()
  const fields: Record<string, HistoryField> = {
    categoryId: {
      label: 'Category',
      format: (value) =>
        value === budget.categoryId ? budget.categoryName : 'another category',
    },
    amountMinor: {
      label: 'Amount',
      format: moneyRevisionValue(budget.currency),
    },
    currency: { label: 'Currency' },
    effectiveFrom: {
      label: 'Effective from',
      format: dayRevisionValue(style),
    },
    archivedAt: { label: 'Archived', format: timestampRevisionValue() },
  }
  return (
    <HistoryDialog
      title={`Budget history — ${budget.categoryName}`}
      triggerLabel={`Budget history for ${budget.categoryName}`}
      query={budgetRevisionsQuery(userId, budget.id)}
      fields={fields}
    />
  )
}
