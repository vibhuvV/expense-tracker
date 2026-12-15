import {
  HistoryDialog,
  timestampRevisionValue,
  type HistoryField,
} from '../../../components/history-panel'
import { accountRevisionsQuery } from '../client/queries'
import { ACCOUNT_KIND_LABELS } from './account-dialog'
import type { AccountWithBalance } from '../schema'

const capitalize = (value: string): string =>
  value.charAt(0).toUpperCase() + value.slice(1)

/**
 * One account's edit history (AC14.2): an icon button on the account
 * card opening the shared history dialog. Diffs carry name/type/kind/
 * notes plus the archive instant; the kind enum renders through the
 * dialog's own labels so history reads like the rest of the page.
 */
export function AccountHistoryDialog({
  userId,
  account,
}: {
  userId: string
  account: AccountWithBalance
}) {
  const fields: Record<string, HistoryField> = {
    name: { label: 'Name' },
    type: { label: 'Type', format: (value) => capitalize(String(value)) },
    kind: {
      label: 'Kind',
      format: (value) =>
        typeof value === 'string' && value in ACCOUNT_KIND_LABELS
          ? ACCOUNT_KIND_LABELS[value as keyof typeof ACCOUNT_KIND_LABELS]
          : String(value),
    },
    currency: { label: 'Currency' },
    notes: { label: 'Notes' },
    archivedAt: { label: 'Archived', format: timestampRevisionValue() },
  }
  return (
    <HistoryDialog
      title={`Account history — ${account.name}`}
      triggerLabel={`Account history for ${account.name}`}
      query={accountRevisionsQuery(userId, account.id)}
      fields={fields}
    />
  )
}
