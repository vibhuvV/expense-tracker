/**
 * Transactions server functions — the client-facing boundary of this feature
 * (Architecture §7). Literal `createServerFn` chains only: the Start compiler
 * transforms a chain when — and only when — `createServerFn(...)` starts it
 * and a simple identifier receives it.
 *
 * Every protected chain attaches the shared `sessionMiddleware` (the real
 * security boundary) and funnels errors through `runProtected`. Business
 * logic lives in service.ts; this file holds none.
 */
import { createServerFn } from '@tanstack/react-start'

import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import { requireCardEntryEnabled } from '../../payment-cards/server/write-gate'
import { todayIn } from '../../../lib/dates'
import {
  listQuery,
  transactionIdInput,
  trashQuery,
  updateTransactionInput,
  createPaymentTransactionInput,
} from '../schema'
import {
  createTransaction as createTransactionService,
  emptyTrash as emptyTrashService,
  getSpendingSummary,
  listRevisions as listRevisionsService,
  listTransactions as listTransactionsService,
  listTrash as listTrashService,
  purgeTransaction as purgeTransactionService,
  restoreTransaction as restoreTransactionService,
  softDeleteTransaction as softDeleteTransactionService,
  updateTransaction as updateTransactionService,
} from './service'
import { transactionValidator } from './validation'

/** Reads are safe to cache-bust per request; the middleware sends no-store. */
export const listTransactions = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(listQuery))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listTransactionsService(context.scope, data),
    ),
  )

export const listTrash = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(trashQuery))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listTrashService(context.scope, data),
    ),
  )

export const listRevisions = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(transactionIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listRevisionsService(context.scope, data),
    ),
  )

/** Mutations are always POST (Architecture §7); `now` stays server-side. */
export const createTransaction = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(createPaymentTransactionInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => {
      if (data.kind === 'transfer' || data.paymentMethod === 'card')
        requireCardEntryEnabled()
      return createTransactionService(context.scope, data, new Date())
    }),
  )

export const updateTransaction = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(updateTransactionInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () => {
      if (
        data.cardId !== undefined ||
        data.isRefund !== undefined ||
        data.paymentMethod !== undefined
      )
        requireCardEntryEnabled()
      return updateTransactionService(context.scope, data, new Date())
    }),
  )

export const softDeleteTransaction = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(transactionIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      softDeleteTransactionService(context.scope, data, new Date()),
    ),
  )

export const restoreTransaction = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(transactionIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      restoreTransactionService(context.scope, data, new Date()),
    ),
  )

export const purgeTransaction = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(transactionValidator(transactionIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      purgeTransactionService(context.scope, data),
    ),
  )

/** Empty Trash (AC14.1): no input to validate — the scope IS the request. */
export const emptyTrash = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () => emptyTrashService(context.scope)),
  )

/**
 * "Today" in the signed-in user's time zone (AC3.1's date default, the
 * transactions month view). Computing it HERE keeps ADR-0006's rule intact
 * on client-side navigations too: the loader awaits this function, which is
 * a local call during SSR and a tiny RPC in the browser — the browser never
 * converts an instant to a day, and no Temporal ships to the client.
 */
export const getAppToday = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () =>
      Promise.resolve(todayIn(context.timeZone, new Date())),
    ),
  )

export const getRecentSpending = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () =>
      getSpendingSummary(context.scope, todayIn(context.timeZone, new Date())),
    ),
  )
