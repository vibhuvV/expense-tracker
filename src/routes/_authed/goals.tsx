import { createFileRoute } from '@tanstack/react-router'
import { Target } from 'lucide-react'

import { EmptyState } from '../../components/empty-state'
import { PageHeader } from '../../components/page-header'

export const Route = createFileRoute('/_authed/goals')({ component: GoalsPage })

function GoalsPage() {
  return (
    <>
      <PageHeader title="Goals" description="Save towards what matters." />
      <EmptyState
        icon={Target}
        title="No goals yet"
        body="Savings goals with progress and contributions arrive in Phase 6."
      />
    </>
  )
}
