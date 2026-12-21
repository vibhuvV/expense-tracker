import { authClient } from '../features/auth/client/auth-client'

/** Additional Better Auth fields are untyped in the browser. */
export function useInvestmentReporting(): boolean {
  const { data } = authClient.useSession()
  return (
    (data?.user as { investmentReporting?: boolean } | undefined)
      ?.investmentReporting === true
  )
}
