import { queryOptions, type QueryClient } from '@tanstack/react-query'

import { listGoals } from '../server/functions'
import { goalsKeys } from './keys'
import { readGoalError } from './request-error'

export { goalsKeys } from './keys'

/**
 * The goals list with live progress (AC11.1). The server injects "today"
 * (ADR-0006), so the required-monthly-saving figures never depend on the
 * browser's clock.
 */
export function goalsQuery(userId: string) {
  return queryOptions({
    queryKey: goalsKeys.list(userId),
    queryFn: async ({ signal }) => {
      try {
        return await listGoals({ signal })
      } catch (error) {
        throw new Error(
          (await readGoalError(error, 'Could not load the goals.')).message,
        )
      }
    },
  })
}

/** One helper for the aggregate: the list is the whole family today. */
export function invalidateGoals(client: QueryClient, userId: string) {
  return client.invalidateQueries({ queryKey: goalsKeys.root(userId) })
}
