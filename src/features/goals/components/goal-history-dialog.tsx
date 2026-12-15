import {
  dayRevisionValue,
  HistoryDialog,
  moneyRevisionValue,
  type HistoryField,
} from '../../../components/history-panel'
import { useDateFormat } from '../../../hooks/use-date-format'
import { goalRevisionsQuery } from '../client/queries'
import type { GoalDto } from '../schema'

const capitalize = (value: string): string =>
  value.charAt(0).toUpperCase() + value.slice(1)

/**
 * One goal's edit history (AC14.2): an icon button on the goal card
 * opening the shared history dialog. Goal diffs carry the name, the
 * target in paise (`targetMinor`) and the target date (ISO day or null).
 */
export function GoalHistoryDialog({
  userId,
  goal,
}: {
  userId: string
  goal: GoalDto
}) {
  const style = useDateFormat()
  const fields: Record<string, HistoryField> = {
    name: { label: 'Name' },
    targetMinor: {
      label: 'Target amount',
      format: moneyRevisionValue(goal.currency),
    },
    currency: { label: 'Currency' },
    targetDate: { label: 'Target date', format: dayRevisionValue(style) },
    status: { label: 'Status', format: (value) => capitalize(String(value)) },
  }
  return (
    <HistoryDialog
      title={`Goal history — ${goal.name}`}
      triggerLabel={`Goal history for ${goal.name}`}
      query={goalRevisionsQuery(userId, goal.id)}
      fields={fields}
    />
  )
}
