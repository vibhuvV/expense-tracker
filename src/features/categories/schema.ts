/**
 * Categories Zod contracts (ADR-0009 appendix, ADR-0010) — client-safe: this
 * file is the boundary's single source of truth for data crossing between the
 * browser and the server functions in server/functions.ts. Types come from
 * `z.infer` only.
 */
import { z } from 'zod'

import { categoryColors, categoryIconLabels } from './choices'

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
  isInvestment: z.boolean(),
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
const allowedColors = new Set<string>(categoryColors.map(({ value }) => value))
const icon = z
  .string()
  .trim()
  .refine(
    (value) => Object.hasOwn(categoryIconLabels, value),
    'Choose an icon from the picker.',
  )
const color = z
  .string()
  .toLowerCase()
  .refine(
    (value) => allowedColors.has(value),
    'Choose a color from the palette.',
  )
const categoryId = z
  .string()
  .min(1)
  .regex(/^[^\0]*$/u)

/**
 * Add-category input (AC2.2): name 1–40 characters after trimming, unique per
 * user and kind case-insensitively (the service translates DB conflicts);
 * New colors and icons must be from the shared picker.
 */
export const createCategoryInput = z.object({
  name,
  kind: categoryKindSchema,
  icon,
  color,
  isFixed: z.boolean().default(false),
  isInvestment: z.boolean().optional(),
})
export type CreateCategoryInput = z.infer<typeof createCategoryInput>

/**
 * The dialog's draft shape WITHOUT picker membership: an edit keeps whatever
 * legacy appearance the user did not change, and the server enforces the
 * allowlist on the submitted diff (the picker makes off-palette input
 * impossible in the UI anyway). One schema for both add and edit keeps
 * TanStack Form's validator typing simple.
 */
export const categoryDraftInput = z.object({
  name,
  kind: categoryKindSchema,
  icon: z
    .string()
    .trim()
    .min(1, 'Choose an icon.')
    .max(64, 'Use 64 characters or fewer.'),
  color: z
    .string()
    .toLowerCase()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Choose a 6-digit hex color.'),
  isFixed: z.boolean(),
  isInvestment: z.boolean(),
})

/** Omit unchanged values, including any saved appearance outside the picker. */
export const updateCategoryInput = z
  .strictObject({
    id: categoryId,
    name: name.optional(),
    icon: icon.optional(),
    color: color.optional(),
    isFixed: z.boolean().optional(),
    isInvestment: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.icon !== undefined ||
      data.color !== undefined ||
      data.isFixed !== undefined ||
      data.isInvestment !== undefined,
    'Provide at least one category detail to update.',
  )
export type UpdateCategoryInput = z.infer<typeof updateCategoryInput>

/** Target for archive, unarchive and delete. */
export const categoryIdInput = z.strictObject({ id: categoryId })
export type CategoryIdInput = z.infer<typeof categoryIdInput>

const categoryOrder = z
  .array(categoryId)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    'Use each category ID only once.',
  )

/** Complete original and desired orders for one kind, including archived rows. */
export const reorderCategoriesInput = z.strictObject({
  kind: categoryKindSchema,
  expectedIds: categoryOrder,
  ids: categoryOrder,
})
export type ReorderCategoriesInput = z.infer<typeof reorderCategoriesInput>

/** Filters for the category list; archived rows are hidden by default. */
export const listQuery = z.object({
  kind: categoryKindSchema.optional(),
  includeArchived: z.boolean().default(false),
})
export type ListQuery = z.infer<typeof listQuery>

/**
 * AC2.5 "Move N transactions to…" then delete: reassign every transaction
 * (including trash) from `from` to `to`, then delete `from`, in ONE
 * transaction. Both must exist and be owned (else 404); the service rejects
 * `from === to`, kind mismatches and archived targets.
 */
export const reassignAndDeleteInput = z
  .strictObject({ from: categoryId, to: categoryId })
  .refine((data) => data.from !== data.to, 'Choose two different categories.')
export type ReassignAndDeleteInput = z.infer<typeof reassignAndDeleteInput>

export const reassignResultDto = z.object({
  /** Transactions moved to the target category (trash rows included). */
  moved: z.number().int(),
  fromId: z.string(),
  toId: z.string(),
})
export type ReassignResult = z.infer<typeof reassignResultDto>
