/**
 * Goals server functions — the client-facing boundary of this feature
 * (Architecture §7). Literal `createServerFn` chains only: the Start
 * compiler transforms a chain when — and only when — `createServerFn(...)`
 * starts it and a simple identifier receives it.
 *
 * Every protected chain attaches the shared `sessionMiddleware` (the real
 * security boundary) and funnels errors through `runProtected`. Business
 * logic lives in service.ts; this file holds none. "Today" is computed
 * HERE, server-side, in the signed-in user's time zone (ADR-0006).
 */
import { createServerFn } from '@tanstack/react-start'

import { todayIn } from '../../../lib/dates'
import { runProtected, sessionMiddleware } from '../../../server/server-fn'
import {
  createGoalInput,
  goalEntryInput,
  goalIdInput,
  updateGoalInput,
} from '../schema'
import {
  achieveGoal as achieveGoalService,
  addGoalEntry as addGoalEntryService,
  archiveGoal as archiveGoalService,
  createGoal as createGoalService,
  listGoalRevisions as listGoalRevisionsService,
  listGoalTrash as listGoalTrashService,
  listGoals as listGoalsService,
  purgeGoal as purgeGoalService,
  unarchiveGoal as unarchiveGoalService,
  updateGoal as updateGoalService,
  withdrawGoalEntry as withdrawGoalEntryService,
} from './service'
import { goalValidator } from './validation'

/** The server-side "today" in the signed-in user's zone (ADR-0006). */
function appToday(timeZone: string): string {
  return todayIn(timeZone, new Date())
}

/** AC11.1: every goal with progress and the required monthly saving. */
export const listGoals = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () =>
      listGoalsService(context.scope, appToday(context.timeZone)),
    ),
  )

export const createGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(createGoalInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      createGoalService(context.scope, data, new Date()),
    ),
  )

export const updateGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(updateGoalInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      updateGoalService(context.scope, data, new Date()),
    ),
  )

/** AC11.2: archive is the only removal (a goal with entries is never deleted). */
export const archiveGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(goalIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      archiveGoalService(context.scope, data, new Date()),
    ),
  )

/** AC14.1: restore an archived goal to its pre-archive status. */
export const unarchiveGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(goalIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      unarchiveGoalService(context.scope, data, new Date()),
    ),
  )

/** AC14.1: permanently delete an archived goal — refused when it has
 * entries (AC11.2: goals with entries are never permanently deletable). */
export const purgeGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(goalIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      purgeGoalService(context.scope, data),
    ),
  )

/** AC14.2: one goal's edit history, newest first (capped). */
export const listGoalRevisions = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(goalIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      listGoalRevisionsService(context.scope, data),
    ),
  )

/** AC14.1: the goals' Trash entries (capped, newest archive first). */
export const listGoalTrash = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) =>
    runProtected(context.requestId, () => listGoalTrashService(context.scope)),
  )

/** AC11.1: the terminal "reached it" milestone. */
export const achieveGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(goalIdInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      achieveGoalService(context.scope, data, new Date()),
    ),
  )

/** AC11.3: entries move progress and NEVER create transactions. */
export const addGoalEntry = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(goalEntryInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      addGoalEntryService(context.scope, data, new Date()),
    ),
  )

export const withdrawGoalEntry = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator(goalValidator(goalEntryInput))
  .handler(({ data, context }) =>
    runProtected(context.requestId, () =>
      withdrawGoalEntryService(context.scope, data, new Date()),
    ),
  )
