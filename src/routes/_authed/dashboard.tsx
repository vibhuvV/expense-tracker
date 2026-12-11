import { createFileRoute } from '@tanstack/react-router'
import { LayoutDashboard } from 'lucide-react'

import { EmptyState } from '../../components/empty-state'
import { PageHeader } from '../../components/page-header'

export const Route = createFileRoute('/_authed/dashboard')({
  component: DashboardPage,
})

function DashboardPage() {
  return (
    <>
      <PageHeader title="Dashboard" description="Your money at a glance." />
      <EmptyState
        icon={LayoutDashboard}
        title="Nothing to summarise yet"
        body="KPIs, trends and insights arrive in Phase 5, once there is data to show."
      />
    </>
  )
}
