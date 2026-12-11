import { createFileRoute } from '@tanstack/react-router'
import { ChartLine } from 'lucide-react'

import { EmptyState } from '../../components/empty-state'
import { PageHeader } from '../../components/page-header'

export const Route = createFileRoute('/_authed/net-worth')({
  component: NetWorthPage,
})

function NetWorthPage() {
  return (
    <>
      <PageHeader
        title="Net worth"
        description="Assets minus liabilities, over time."
      />
      <EmptyState
        icon={ChartLine}
        title="No accounts yet"
        body="Accounts, balances and the net-worth history chart arrive in Phase 7."
      />
    </>
  )
}
