import { InvestmentSettings } from '../../features/investments/components/investment-settings'
import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { Tag } from 'lucide-react'

import { SettingsPage } from '../../components/settings-page'
import { authClient } from '../../features/auth/client/auth-client'
import {
  DATE_FORMATS,
  DEFAULT_DATE_FORMAT,
} from '../../features/auth/contracts'
import { integrationStatusOptions } from '../../features/mcp/client/consent-query'
import { ChatGptPanel } from '../../features/mcp/components/chatgpt-panel'
import { disconnectMcpClient } from '../../features/mcp/server/functions'
import { updateProfile } from '../../features/auth/server/functions'
import { PaymentMethods } from '../../features/payment-cards/components/payment-methods'

/**
 * Settings (AC17.1–AC17.3): thin composition — the session supplies the
 * current values, the auth feature's updateProfile persists them, and the
 * session is refetched afterwards so the new name shows up immediately
 * (Better Auth re-reads the user row per request). The time zone and date
 * format live on the user row but are not part of the default client
 * session type, so they are read defensively with the database defaults
 * as fallback. Change password and sign out everywhere go through the
 * Better Auth client's own endpoints; this file only maps their result
 * shapes into errors the form can show (the client resolves rather than
 * throws).
 */
export const Route = createFileRoute('/_authed/settings')({
  component: SettingsRoute,
})

function SettingsRoute() {
  const { data: session, refetch } = authClient.useSession()
  const navigate = useNavigate()
  // Integrations status loads in the background; the panel renders its own
  // empty state until the real writes flag and consents arrive.
  const statusQuery = useQuery(integrationStatusOptions())
  if (!session) return null // The protected parent handles session loading.

  const user = session.user as {
    timeZone?: string
    dateFormat?: string
  }
  const timeZone = user.timeZone || 'Asia/Kolkata'
  // Narrow defensively like useDateFormat: a stale session payload with a
  // value outside the tuple must never reach the typed profile prop.
  const dateFormat = (DATE_FORMATS as readonly string[]).includes(
    user.dateFormat ?? '',
  )
    ? (user.dateFormat as (typeof DATE_FORMATS)[number])
    : DEFAULT_DATE_FORMAT

  return (
    <SettingsPage
      profile={{
        name: session.user.name,
        email: session.user.email,
        timeZone,
        dateFormat,
      }}
      onSave={async (input) => {
        const updated = await updateProfile({ data: input })
        await refetch()
        return updated
      }}
      onChangePassword={async ({ currentPassword, newPassword }) => {
        // revokeOtherSessions stays off: keeping this session alive is the
        // least surprising behaviour; "Sign out everywhere" is its own,
        // explicit action below.
        const { error } = await authClient.changePassword({
          currentPassword,
          newPassword,
        })
        if (error) {
          // Wrong current password arrives as 400 INVALID_PASSWORD; every
          // other failure keeps the same shape. One friendly line each —
          // and the passwords themselves never appear in any message.
          throw new Error(
            error.code === 'INVALID_PASSWORD'
              ? 'That current password does not match — try again.'
              : 'Could not change the password. Try again.',
          )
        }
      }}
      onSignOutEverywhere={async () => {
        const { error } = await authClient.revokeSessions()
        if (error) return 'Could not sign out everywhere. Try again.'
        await navigate({ to: '/login' })
      }}
      investmentSlot={
        <InvestmentSettings
          userId={session.user.id}
          dateFormat={dateFormat}
          refresh={async () => {
            await refetch()
          }}
        />
      }
      paymentMethodsSlot={
        <PaymentMethods userId={session.user.id} dateFormat={dateFormat} />
      }
      integrationsSlot={
        <div>
          {statusQuery.isError && (
            <div role="status" className="alert alert-warning mb-3 text-sm">
              <span>
                Couldn&apos;t load the ChatGPT connection status. Reload the
                page to retry — your saved data is unaffected.
              </span>
            </div>
          )}
          <ChatGptPanel
            status={
              statusQuery.data
                ? {
                    writesEnabled: statusQuery.data.writesEnabled,
                    consents: statusQuery.data.consents.map((consent) => ({
                      id: consent.id,
                      clientId: consent.clientId,
                      scopes: consent.scopes,
                      createdAt: consent.createdAt,
                    })),
                  }
                : { writesEnabled: false, consents: [] }
            }
            dateFormat={dateFormat}
            onDisconnect={async (id) => {
              try {
                // Revokes the consent row AND the client's refresh/access
                // tokens in one transaction (security review, plan step 2) —
                // outstanding access tokens die immediately.
                await disconnectMcpClient({ data: { consentId: id } })
              } catch {
                return 'Could not disconnect ChatGPT. Try again.'
              }
              await statusQuery.refetch()
            }}
          />
        </div>
      }
      categoriesSlot={
        <Link to="/settings/categories" className="btn btn-outline btn-sm">
          <Tag aria-hidden="true" className="size-4" />
          Categories
        </Link>
      }
    />
  )
}
