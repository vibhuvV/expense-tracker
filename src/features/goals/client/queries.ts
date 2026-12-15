import { queryOptions, type QueryClient } from '@tanstack/react-query'

import { invalidateHealthScore } from '../../health-score/client/keys'
import {
  listGoalRevisions,
  listGoalTrash,
  listGoals,
} from '../server/functions'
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

/** AC14.2: one goal's edit history, newest first (capped). */
export function goalRevisionsQuery(userId: string, goalId: string) {
  return queryOptions({
    queryKey: goalsKeys.revisions(userId, goalId),
    queryFn: async ({ signal }) => {
      try {
        return await listGoalRevisions({ data: { id: goalId }, signal })
      } catch (error) {
        throw new Error(
          (await readGoalError(error, 'Could not load the history.')).message,
        )
      }
    },
  })
}

/** AC14.1: the goals' Trash entries (capped, newest archive first). */
export function goalTrashQuery(userId: string) {
  return queryOptions({
    queryKey: goalsKeys.trash(userId),
    queryFn: async ({ signal }) => {
      try {
        return await listGoalTrash({ signal })
      } catch (error) {
        throw new Error(
          (await readGoalError(error, 'Could not load the deleted goals.'))
            .message,
        )
      }
    },
  })
}

/**
 * One helper for the aggregate: the list is the whole family today (the
 * Trash is nested under the root), plus the health score (8.4 handoff —
 * the savings-rate component reads goal progress).
 */
export function invalidateGoals(client: QueryClient, userId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: goalsKeys.root(userId) }),
    invalidateHealthScore(client, userId),
  ])
}
