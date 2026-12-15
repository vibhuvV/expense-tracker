import {
  dayRevisionValue,
  HistoryDialog,
  moneyRevisionValue,
  timestampRevisionValue,
  type HistoryField,
} from '../../../components/history-panel'
import { useDateFormat } from '../../../hooks/use-date-format'
import { ruleRevisionsQuery } from '../client/queries'
import type { RecurringRuleDto } from '../schema'

const capitalize = (value: string): string =>
  value.charAt(0).toUpperCase() + value.slice(1)

/**
 * One rule's edit history (AC14.2): an icon button on the rule card
 * opening the shared history dialog, with the rule's own field labels —
 * money rendered from the stored paise, days in the user's style, and
 * the category id resolved against the CURRENT name only (history keeps
 * ids; renamed or archived categories read as 'another category').
 */
export function RuleHistoryDialog({
  userId,
  rule,
}: {
  userId: string
  rule: RecurringRuleDto
}) {
  const style = useDateFormat()
  const fields: Record<string, HistoryField> = {
    kind: { label: 'Type', format: (value) => capitalize(String(value)) },
    title: { label: 'Title' },
    notes: { label: 'Note' },
    amountMinor: {
      label: 'Amount',
      // The diff stores integer paise — formatMoney only (money rules).
      format: moneyRevisionValue(rule.currency),
    },
    currency: { label: 'Currency' },
    categoryId: {
      label: 'Category',
      format: (value) =>
        value === rule.categoryId ? rule.categoryName : 'another category',
    },
    frequency: {
      label: 'Frequency',
      format: (value) => capitalize(String(value)),
    },
    startDate: { label: 'Start date', format: dayRevisionValue(style) },
    endDate: { label: 'End date', format: dayRevisionValue(style) },
    generateFromDate: {
      label: 'Generate from',
      format: dayRevisionValue(style),
    },
    status: { label: 'Status', format: (value) => capitalize(String(value)) },
    deletedAt: { label: 'Deleted', format: timestampRevisionValue() },
  }
  return (
    <HistoryDialog
      title={`Rule history — ${rule.title}`}
      triggerLabel={`Rule history for ${rule.title}`}
      query={ruleRevisionsQuery(userId, rule.id)}
      fields={fields}
    />
  )
}
