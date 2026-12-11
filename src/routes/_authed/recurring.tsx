import { createFileRoute } from '@tanstack/react-router'
import { Repeat } from 'lucide-react'

import { EmptyState } from '../../components/empty-state'
import { PageHeader } from '../../components/page-header'

export const Route = createFileRoute('/_authed/recurring')({
  component: RecurringPage,
})

function RecurringPage() {
  return (
    <>
      <PageHeader
        title="Recurring"
        description="Bills and income that repeat."
      />
      <EmptyState
        icon={Repeat}
        title="No rules yet"
        body="Recurring rules and the upcoming-bills view arrive in Phase 4."
      />
    </>
  )
}
