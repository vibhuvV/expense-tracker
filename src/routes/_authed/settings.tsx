import { Link, createFileRoute } from '@tanstack/react-router'
import { Tag } from 'lucide-react'

import { SettingsPage } from '../../components/settings-page'
import { authClient } from '../../features/auth/client/auth-client'
import { updateProfile } from '../../features/auth/server/functions'

/**
 * Settings (AC17.1–AC17.2): thin composition — the session supplies the
 * current values, the auth feature's updateProfile persists them, and the
 * session is refetched afterwards so the new name shows up immediately
 * (Better Auth re-reads the user row per request). The time zone lives on
 * the user row but is not part of the default client session type, so it
 * is read defensively with the database default as fallback.
 */
export const Route = createFileRoute('/_authed/settings')({
  component: SettingsRoute,
})

function SettingsRoute() {
  const { data: session, refetch } = authClient.useSession()
  if (!session) return null // The protected parent handles session loading.

  const timeZone =
    (session.user as { timeZone?: string }).timeZone || 'Asia/Kolkata'

  return (
    <SettingsPage
      profile={{
        name: session.user.name,
        email: session.user.email,
        timeZone,
      }}
      onSave={async (input) => {
        const updated = await updateProfile({ data: input })
        await refetch()
        return updated
      }}
      categoriesSlot={
        <Link
          to="/settings/categories"
          className="card w-full border border-base-300 bg-base-200/40 hover:bg-base-200"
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
      }
    />
  )
}
