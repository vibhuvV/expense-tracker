import { createFileRoute, Link } from '@tanstack/react-router'

import { authClient } from '../../../features/auth/client/auth-client'
import { TrashPage } from '../../../features/transactions/components/trash-page'

/** Unified Trash (AC14.1): restore or permanently delete anything removed
 * — transactions, rules, budgets, goals and accounts in one list. */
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
