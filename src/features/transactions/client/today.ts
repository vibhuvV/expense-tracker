import { todayIn } from '../../../lib/dates'
import { USER_TIME_ZONE } from '../../../components/format'

/**
 * "Today" for the transactions route loader. During SSR this runs ON THE
 * SERVER in the user's zone — the rule's primary path (root AGENTS.md,
 * src/lib/dates.ts). During client-side navigations TanStack Router re-runs
 * loaders in the browser (Temporal ships in every supported browser), which
 * the task brief accepts for this phase: the value only anchors the default
 * month view and the add-transaction date default, and it matches the
 * server's answer because every account's zone is the default
 * ('Asia/Kolkata') until the Phase 4 settings page exists.
 */
export function routeToday(): string {
  return todayIn(USER_TIME_ZONE, new Date())
}
