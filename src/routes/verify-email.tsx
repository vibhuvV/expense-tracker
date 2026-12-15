import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'

import { AuthCard } from '../features/auth/components/auth-card'
import { VerifyEmailPanel } from '../features/auth/components/verify-email-panel'
import { authCallbackSearch } from '../features/auth/client/auth-schema'
import { redirectSignedIn } from '../features/auth/client/route-session'

export const Route = createFileRoute('/verify-email')({
  beforeLoad: ({ search }) => {
    if (!search.token) return redirectSignedIn()
  },
  validateSearch: zodValidator(authCallbackSearch),
  component: VerifyEmailPage,
})

function VerifyEmailPage() {
  const { token, error } = Route.useSearch()

  return (
    <AuthCard>
      <VerifyEmailPanel token={token} error={error} />
    </AuthCard>
  )
}
