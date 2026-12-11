import { createFileRoute } from '@tanstack/react-router'
import { Wallet } from 'lucide-react'

import { EmptyState } from '../../components/empty-state'
import { PageHeader } from '../../components/page-header'

export const Route = createFileRoute('/_authed/budgets')({
  component: BudgetsPage,
})

function BudgetsPage() {
  return (
    <>
      <PageHeader title="Budgets" description="Monthly limits per category." />
      <EmptyState
        icon={Wallet}
        title="No budgets yet"
        body="Category budgets with progress against spending arrive in Phase 6."
      />
    </>
  )
}
