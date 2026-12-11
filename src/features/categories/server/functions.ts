/**
 * Categories server functions — the client-facing boundary of this feature
 * (Architecture §7). Literal `createServerFn` chains only: the Start compiler
 * transforms a chain when — and only when — `createServerFn(...)` starts it
 * and a simple identifier receives it, so no factory may wrap these.
 *
 * Every protected chain attaches the shared `sessionMiddleware` (the real
 * security boundary; a route guard is UX only) and funnels errors through
 * `runProtected`. Business logic lives in service.ts; this file holds none.
 */
import { createServerFn } from '@tanstack/react-start'
import { zodValidator } from '@tanstack/zod-adapter'

import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import { createCategoryInput, listQuery } from '../schema'
import {
  createCategory as createCategoryService,
  listCategories as listCategoriesService,
} from './service'

/** Reads are safe to cache-bust per request; the middleware sends no-store. */
export const listCategories = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(zodValidator(listQuery))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listCategoriesService(context.scope, data),
    ),
  )

/** Mutations are always POST (Architecture §7). */
export const createCategory = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(zodValidator(createCategoryInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      createCategoryService(context.scope, data, new Date()),
    ),
  )
