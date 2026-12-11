/**
 * Categories Zod contracts (ADR-0009 appendix, ADR-0010) — client-safe: this
 * file is the boundary's single source of truth for data crossing between the
 * browser and the server functions in server/functions.ts. Types come from
 * `z.infer` only.
 */
import { z } from 'zod'

export const categoryKindSchema = z.enum(['expense', 'income'])
export type CategoryKind = z.infer<typeof categoryKindSchema>

/** A category as the client sees it (row projection; no user_id). */
export const categoryDto = z.object({
  id: z.string(),
  name: z.string(),
  kind: categoryKindSchema,
  icon: z.string(),
  color: z.string(),
  isFixed: z.boolean(),
  isArchived: z.boolean(),
  isSeed: z.boolean(),
  sortOrder: z.number().int(),
  /** ISO 8601 timestamps — serialisable across the server-function wire. */
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type CategoryDto = z.infer<typeof categoryDto>

/**
 * Add-category input (AC2.2): name 1–40 characters after trimming, unique per
 * user and kind case-insensitively (enforced by the service + DB index);
 * colour is a 6-digit hex; icon is a non-empty lucide name string.
 */
export const createCategoryInput = z.object({
  name: z.string().trim().min(1).max(40),
  kind: categoryKindSchema,
  icon: z.string().trim().min(1).max(64),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  isFixed: z.boolean().default(false),
})
export type CreateCategoryInput = z.infer<typeof createCategoryInput>

/** Filters for the category list; archived rows are hidden by default. */
export const listQuery = z.object({
  kind: categoryKindSchema.optional(),
  includeArchived: z.boolean().default(false),
})
export type ListQuery = z.infer<typeof listQuery>
