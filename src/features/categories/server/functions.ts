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

import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  categoryIdInput,
  createCategoryInput,
  listQuery,
  reassignAndDeleteInput,
  reorderCategoriesInput,
  updateCategoryInput,
} from '../schema'
import {
  archiveCategory as archiveCategoryService,
  createCategory as createCategoryService,
  deleteCategory as deleteCategoryService,
  listCategories as listCategoriesService,
  reassignAndDelete as reassignAndDeleteService,
  reorderCategories as reorderCategoriesService,
  unarchiveCategory as unarchiveCategoryService,
  updateCategory as updateCategoryService,
} from './service'
import { categoryValidator, unwrapCategoryInput } from './validation'

/** Reads are safe to cache-bust per request; the middleware sends no-store. */
export const listCategories = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(listQuery))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listCategoriesService(context.scope, unwrapCategoryInput(data)),
    ),
  )

/** Mutations are always POST (Architecture §7). */
export const createCategory = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(createCategoryInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      createCategoryService(
        context.scope,
        unwrapCategoryInput(data),
        new Date(),
      ),
    ),
  )

export const updateCategory = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(updateCategoryInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      updateCategoryService(
        context.scope,
        unwrapCategoryInput(data),
        new Date(),
      ),
    ),
  )

export const archiveCategory = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(categoryIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      archiveCategoryService(
        context.scope,
        unwrapCategoryInput(data),
        new Date(),
      ),
    ),
  )

export const unarchiveCategory = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(categoryIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      unarchiveCategoryService(
        context.scope,
        unwrapCategoryInput(data),
        new Date(),
      ),
    ),
  )

export const deleteCategory = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(categoryIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      deleteCategoryService(context.scope, unwrapCategoryInput(data)),
    ),
  )

export const reorderCategories = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(reorderCategoriesInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      reorderCategoriesService(
        context.scope,
        unwrapCategoryInput(data),
        new Date(),
      ),
    ),
  )

/** AC2.5: move N transactions to another category, then delete this one. */
export const reassignAndDeleteCategory = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(categoryValidator(reassignAndDeleteInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      reassignAndDeleteService(
        context.scope,
        unwrapCategoryInput(data),
        new Date(),
      ),
    ),
  )
