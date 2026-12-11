import { authClient } from '../features/auth/client/auth-client'
import {
  DATE_FORMATS,
  DEFAULT_DATE_FORMAT,
  type DateFormat,
} from '../features/auth/contracts'

/**
 * The signed-in user's day-display style (owner feature). Read from the
 * Better Auth session — the same source the user menu and the Settings
 * page use — narrowed defensively to the DATE_FORMATS tuple (the session
 * payload is untyped for additional fields in the client bundle, and a
 * stale or foreign value must never crash a render).
 *
 * Hydration safety: `useSession` carries no data during SSR AND during the
 * first client render (the session store fetches on mount), so both passes
 * render DEFAULT_DATE_FORMAT and the markup matches — the same behaviour
 * the user menu's skeleton relies on. A user with a non-default format
 * sees dates settle into their style once the session lands.
 */
export function useDateFormat(): DateFormat {
  const { data } = authClient.useSession()
  const stored = (data?.user as { dateFormat?: string } | undefined)?.dateFormat
  return (DATE_FORMATS as readonly string[]).includes(stored ?? '')
    ? (stored as DateFormat)
    : DEFAULT_DATE_FORMAT
}
