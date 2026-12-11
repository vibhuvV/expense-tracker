import { queryOptions, type QueryClient } from '@tanstack/react-query'

import type { ListQuery } from '../schema'
import { listCategories } from '../server/functions'
import { readCategoryError } from './request-error'

export const categoryKeys = {
  all: (userId: string) => ['categories', userId] as const,
  list: (userId: string, filters: ListQuery) =>
    [...categoryKeys.all(userId), 'list', filters] as const,
}

export function categoriesQuery(userId: string, filters: ListQuery) {
  return queryOptions({
    queryKey: categoryKeys.list(userId, filters),
    queryFn: async ({ signal }) => {
      try {
        return await listCategories({ data: filters, signal })
      } catch (error) {
        const details = await readCategoryError(
          error,
          'Could not load categories.',
        )
        throw new Error(details.message)
      }
    },
  })
}

export function invalidateCategories(client: QueryClient, userId: string) {
  return client.invalidateQueries({ queryKey: categoryKeys.all(userId) })
}
