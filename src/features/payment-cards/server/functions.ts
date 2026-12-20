import { createServerFn } from '@tanstack/react-start'
import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  createPaymentCardInput,
  getPaymentCardInput,
  listPaymentCardsInput,
  setPaymentCardArchivedInput,
  updatePaymentCardInput,
} from '../schema'
import { env } from '../../../lib/env'
import { requireCardEntryEnabled } from './write-gate'
import * as service from './service'
import { cardValidator } from './validation'

export const listPaymentCards = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(cardValidator(listPaymentCardsInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, async () => ({
      ...(await service.listPaymentCards(context.scope, data, new Date())),
      entryEnabled: env.cardEntryEnabled,
    })),
  )

export const getPaymentCard = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(cardValidator(getPaymentCardInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      service.getPaymentCard(context.scope, data, new Date()),
    ),
  )

export const createPaymentCard = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(cardValidator(createPaymentCardInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => {
      requireCardEntryEnabled()
      return service.createPaymentCard(context.scope, data, new Date())
    }),
  )

export const updatePaymentCard = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(cardValidator(updatePaymentCardInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => {
      requireCardEntryEnabled()
      return service.updatePaymentCard(context.scope, data, new Date())
    }),
  )

export const setPaymentCardArchived = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(cardValidator(setPaymentCardArchivedInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => {
      requireCardEntryEnabled()
      return service.setPaymentCardArchived(context.scope, data, new Date())
    }),
  )
