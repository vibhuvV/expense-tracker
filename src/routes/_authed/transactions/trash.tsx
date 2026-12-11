import { createFileRoute, Link } from '@tanstack/react-router'

import { authClient } from '../../../features/auth/client/auth-client'
import { TrashPage } from '../../../features/transactions/components/trash-page'

/** Trash (AC3.4): restore or delete forever, per transaction. */
export const Route = createFileRoute('/_authed/transactions/trash')({
  component: TrashRoute,
})

function TrashRoute() {
  const { data: session } = authClient.useSession()
  if (!session) return null // The protected parent handles session loading.

  return (
    <TrashPage
      userId={session.user.id}
      backSlot={
        <Link to="/transactions" className="btn btn-ghost btn-sm">
          ← Transactions
        </Link>
      }
    />
  )
}
