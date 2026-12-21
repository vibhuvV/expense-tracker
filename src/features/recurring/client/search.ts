/**
 * The recurring pages' URL contracts (AC5.8, AC6.1): the status filter on
 * /recurring plus the ?draft= and ?rule= deep links, and the ?month= param
 * on /calendar. Kept here — client-safe and unit-testable — so the route
 * files stay thin (loader + composition) and the URL behaviour can be
 * asserted without importing a route module (which would drag the whole
 * server graph into a client bundle).
 */
import { z } from 'zod'

import { recurringStatusSchema, upcomingFilters } from '../schema'

/** Absent = default: every status, no deep link (?status=active etc.). */
export const recurringSearchSchema = z.object({
  investmentsOnly: z.literal(true).optional().catch(undefined),
  status: recurringStatusSchema.optional().catch(undefined),
  /** Source transaction for the "Make recurring" prefill (AC5.9). */
  draft: z.uuid().optional().catch(undefined),
  /** A rule to open for editing (AC6.4 calendar deep link). */
  rule: z.uuid().optional().catch(undefined),
})
export type RecurringSearch = z.infer<typeof recurringSearchSchema>

/** Absent = the server's default month (today's month in the user's zone). */
export const calendarSearchSchema = z.object({
  month: upcomingFilters.shape.month.optional().catch(undefined),
})
export type CalendarSearch = z.infer<typeof calendarSearchSchema>
