/**
 * The goals feature's shared vocabulary (same pattern as recurring's
 * contracts, task 4.4): ONE tuple constant for the status enum, from which
 * the Drizzle pgEnum (src/db/schema/goals.ts) and the Zod contracts
 * (schema.ts) both derive their types.
 *
 * This module imports NOTHING, so the client-safe schema.ts can re-export
 * the union without dragging server code into the browser bundle.
 */

/**
 * Lifecycle of a savings goal (AC11.1–AC11.2): archive is the only removal
 * (a goal with entries can never be deleted — the entries' composite FK is
 * ON DELETE RESTRICT); achieve is a manual, terminal milestone.
 */
export const GOAL_STATUSES = ['active', 'achieved', 'archived'] as const
export type GoalStatus = (typeof GOAL_STATUSES)[number]
