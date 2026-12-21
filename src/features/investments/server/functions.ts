import { createServerFn } from '@tanstack/react-start'
import { sessionMiddleware, runProtected } from '../../../server/server-fn'
import { reviewDecision } from '../schema'
import { reviewInvestments, applyReview } from './service'

export const getInvestmentReview = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () => reviewInvestments(context.scope)),
  )

export const saveInvestmentReview = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(reviewDecision)
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      applyReview(context.scope, data, new Date()),
    ),
  )
