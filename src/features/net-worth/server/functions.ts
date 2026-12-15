/**
 * Net worth server functions — the client-facing boundary of this feature
 * (Architecture §7). Literal `createServerFn` chains only: the Start
 * compiler transforms a chain when — and only when — `createServerFn(...)`
 * starts it and a simple identifier receives it.
 *
 * Every protected chain attaches the shared `sessionMiddleware` (the real
 * security boundary) and funnels errors through `runProtected`. Business
 * logic lives in service.ts; this file holds none. Reads are GET, writes
 * POST; "today" defaults are computed HERE, server-side, in the signed-in
 * user's time zone (ADR-0006).
 */
import { createServerFn } from '@tanstack/react-start'

import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  archiveAccountInput,
  createAccountInput,
  saveSnapshotsInput,
  seriesQueryInput,
  snapshotsListInput,
  updateAccountInput,
} from '../schema'
import {
  archiveAccount as archiveAccountService,
  createAccount as createAccountService,
  getCurrentView as getCurrentViewService,
  getSeries as getSeriesService,
  listSnapshots as listSnapshotsService,
  updateAccount as updateAccountService,
  upsertSnapshots as upsertSnapshotsService,
} from './service'
import { netWorthValidator } from './validation'

/**
 * AC10.3/AC10.6: every account with its current balance plus the
 * per-currency totals (archived excluded from the totals, present in the
 * list). As-of the user's today; no input.
 */
export const listNetWorthAccounts = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () =>
      getCurrentViewService(context.scope, new Date()),
    ),
  )

/** AC10.2: save one date's balances for the given accounts in one call. */
export const saveNetWorthSnapshots = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(netWorthValidator(saveSnapshotsInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      upsertSnapshotsService(context.scope, data, new Date()),
    ),
  )

/** AC10.4: the monthly as-of series for the chart (default 12 months). */
export const getNetWorthSeries = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(netWorthValidator(seriesQueryInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      getSeriesService(context.scope, data, new Date()),
    ),
  )

/** AC10.1: add an account. */
export const createNetWorthAccount = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(netWorthValidator(createAccountInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      createAccountService(context.scope, data, new Date()),
    ),
  )

/** AC10.1: rename / re-classify / edit notes. */
export const updateNetWorthAccount = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(netWorthValidator(updateAccountInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      updateAccountService(context.scope, data, new Date()),
    ),
  )

/** AC10.1: soft-archive an account (history stays). */
export const archiveNetWorthAccount = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(netWorthValidator(archiveAccountInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      archiveAccountService(context.scope, data, new Date()),
    ),
  )

/** The history table's recent snapshots (newest first, default 100). */
export const listNetWorthSnapshots = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(netWorthValidator(snapshotsListInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listSnapshotsService(context.scope, data),
    ),
  )
