import { createFileRoute } from '@tanstack/react-router'
import { ArrowLeftRight } from 'lucide-react'

import { EmptyState } from '../../components/empty-state'
import { PageHeader } from '../../components/page-header'

export const Route = createFileRoute('/_authed/transactions')({
  component: TransactionsPage,
})

function TransactionsPage() {
  return (
    <>
      <PageHeader
        title="Transactions"
        description="Every expense and income, in one list."
      />
      <EmptyState
        icon={ArrowLeftRight}
        title="No transactions yet"
        body="The ledger with quick-add, filters and search arrives in Phase 3."
      />
    </>
  )
}
