import { redirect } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'

import { authClient } from './auth-client'

// Navigation only. Protected server functions still enforce ownership.
export const hasRouteSession = createIsomorphicFn()
  .server(async () => {
    const [{ auth }, { getRequest }] = await Promise.all([
      import('../../../server/auth'),
      import('@tanstack/react-start/server'),
    ])
    const session = await auth.api.getSession({ headers: getRequest().headers })
    return !!session?.user
  })
  .client(async () => {
    const { data, error } = await authClient.getSession()
    if (error) throw new Error('Could not check your session.')
    return !!data?.user
  })

export async function redirectSignedIn() {
  if (await hasRouteSession()) {
    throw redirect({ to: '/dashboard', replace: true })
  }
}
