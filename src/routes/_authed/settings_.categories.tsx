import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { authClient } from '../../features/auth/client/auth-client'
import { CategoriesPage } from '../../features/categories/components/categories-page'
import { categoryKindSchema } from '../../features/categories/schema'

export const Route = createFileRoute('/_authed/settings_/categories')({
  validateSearch: zodValidator(
    z.object({ kind: categoryKindSchema.optional().catch(undefined) }),
  ),
  component: SettingsCategoriesPage,
})

function SettingsCategoriesPage() {
  const { data: session } = authClient.useSession()
  const { kind = 'expense' } = Route.useSearch()
  const navigate = Route.useNavigate()

  if (!session) return null // The protected parent handles session loading and redirects.

  return (
    <CategoriesPage
      key={session.user.id}
      userId={session.user.id}
      kind={kind}
      onKindChange={(next) => {
        if (next !== kind)
          void navigate({ search: { kind: next }, resetScroll: false })
      }}
    />
  )
}
