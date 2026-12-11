import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/** Use the same friendly validation errors for RPCs and direct service calls. */
export function unwrapCategoryInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the category details.',
    {
      fieldErrors: first,
    },
  )
}

export function parseCategoryInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapCategoryInput(schema.safeParse(input))
}

export function categoryValidator<T extends z.ZodType>(schema: T) {
  // Start runs validators before the handler. Defer the throw so runProtected
  // can map it to the same public status and fields as other AppErrors.
  return (input: z.input<T>) => schema.safeParse(input)
}
