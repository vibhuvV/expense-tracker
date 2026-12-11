import { Link, createFileRoute } from '@tanstack/react-router'
import { Tag } from 'lucide-react'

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
      <nav aria-label="Settings">
        <Link
          to="/settings/categories"
          className="card w-full max-w-md border border-base-300 bg-base-200/40 hover:bg-base-200"
        >
          <div className="card-body gap-1 p-4">
            <h2 className="card-title text-base">
              <Tag aria-hidden="true" className="size-4" />
              Categories
            </h2>
            <p className="text-sm text-base-content/70">
              Manage expense and income categories.
            </p>
          </div>
        </Link>
      </nav>
    </>
  )
}
