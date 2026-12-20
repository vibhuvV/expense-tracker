import { infiniteQueryOptions, type QueryClient } from '@tanstack/react-query'

import { readTransactionError } from '../../transactions/client/request-error'
import { listPaymentCards } from '../server/functions'

const paymentCardsKey = (userId: string) => ['payment-cards', userId] as const

export function paymentCardsQueryOptions(
  userId: string,
  filters: { includeArchived?: boolean; asOf?: string } = {},
) {
  return infiniteQueryOptions({
    queryKey: [...paymentCardsKey(userId), filters] as const,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await listPaymentCards({
          data: { ...filters, cursor: pageParam },
          signal,
        })
      } catch (error) {
        const { message } = await readTransactionError(
          error,
          'Could not load payment methods.',
        )
        throw new Error(message)
      }
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
}

export function invalidatePaymentCards(client: QueryClient, userId: string) {
  return client.invalidateQueries({ queryKey: paymentCardsKey(userId) })
}
