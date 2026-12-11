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

const name = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(40, 'Use 40 characters or fewer.')
  .regex(/^[^\0]*$/u, 'Enter a valid name.')
const icon = z
  .string()
  .trim()
  .min(1, 'Choose an icon.')
  .max(64, 'Use 64 characters or fewer for the icon.')
  .regex(/^[^\0]*$/u, 'Choose a valid icon.')
const color = z
  .string()
  .length(7, 'Choose a 6-digit hex color.')
  .regex(/^#[0-9a-fA-F]{6}$/, 'Choose a 6-digit hex color.')
const categoryId = z
  .string()
  .min(1)
  .regex(/^[^\0]*$/u)

/**
 * Add-category input (AC2.2): name 1–40 characters after trimming, unique per
 * user and kind case-insensitively (the service translates DB conflicts);
 * colour is a 6-digit hex; icon is a non-empty lucide name string.
 */
export const createCategoryInput = z.object({
  name,
  kind: categoryKindSchema,
  icon,
  color,
  isFixed: z.boolean().default(false),
})
export type CreateCategoryInput = z.infer<typeof createCategoryInput>

/** Partial edit; kind, order and archive state are not editable here. */
export const updateCategoryInput = z
  .strictObject({
    id: categoryId,
    name: name.optional(),
    icon: icon.optional(),
    color: color.optional(),
    isFixed: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.icon !== undefined ||
      data.color !== undefined ||
      data.isFixed !== undefined,
    'Provide at least one category detail to update.',
  )
export type UpdateCategoryInput = z.infer<typeof updateCategoryInput>

/** Target for archive, unarchive and delete. */
export const categoryIdInput = z.strictObject({ id: categoryId })
export type CategoryIdInput = z.infer<typeof categoryIdInput>

/** Complete order for one kind, including archived categories. */
export const reorderCategoriesInput = z.strictObject({
  kind: categoryKindSchema,
  ids: z
    .array(categoryId)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'Use each category ID only once.',
    ),
})
export type ReorderCategoriesInput = z.infer<typeof reorderCategoriesInput>

/** Filters for the category list; archived rows are hidden by default. */
export const listQuery = z.object({
  kind: categoryKindSchema.optional(),
  includeArchived: z.boolean().default(false),
})
export type ListQuery = z.infer<typeof listQuery>
