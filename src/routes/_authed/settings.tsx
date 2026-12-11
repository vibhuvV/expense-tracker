import { createFileRoute } from '@tanstack/react-router'
import { Settings } from 'lucide-react'

import { EmptyState } from '../../components/empty-state'
import { PageHeader } from '../../components/page-header'

export const Route = createFileRoute('/_authed/settings')({
  component: SettingsPage,
})

function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Preferences for your account."
      />
      <EmptyState
        icon={Settings}
        title="Nothing to configure yet"
        body="Sign-in arrives in Phase 1 and category management in Phase 2."
      />
    </>
  )
}
