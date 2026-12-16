/**
 * Better Auth's isomorphic client (ADR-0004). The only module in the app that
 * instantiates it — every page and component talks to auth through
 * `authClient` so the endpoints, cookies and session store stay in one place.
 *
 * The default base URL is the relative `/api/auth`, which is where the Better
 * Auth handler is mounted (src/routes/api/auth/$.ts). Relative means the
 * browser always hits its own origin (no secret involved); during SSR the
 * store's fetch degrades to an error state, which the UI treats as "no
 * session yet" — the signed-in layout re-checks on the client.
 */
import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { createAuthClient } from 'better-auth/react'

/**
 * `oauthProviderClient` carries the signed OAuth authorization request
 * (`oauth_query`) through sign-in and consent automatically — it only
 * activates when the page URL carries that signed query, so ordinary
 * sign-ins behave exactly as before. The server counterpart (the MCP
 * OAuth provider) is wired in src/server/auth.ts.
 */
export const authClient = createAuthClient({
  plugins: [oauthProviderClient()],
})

/** Where the sign-up screen stashes the just-registered address so the
 * verify-email page can offer a resend without asking for it again. */
export const VERIFY_EMAIL_STORAGE_KEY = 'expense-tracker-verify-email'

export function rememberPendingVerificationEmail(email: string): void {
  try {
    sessionStorage.setItem(VERIFY_EMAIL_STORAGE_KEY, email)
  } catch {
    // Storage unavailable (private mode): the resend fallback just asks the
    // user to sign up again — acceptable degradation.
  }
}

export function readPendingVerificationEmail(): string | null {
  try {
    return sessionStorage.getItem(VERIFY_EMAIL_STORAGE_KEY)
  } catch {
    return null
  }
}
