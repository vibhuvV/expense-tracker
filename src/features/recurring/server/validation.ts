import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/** Use the same friendly validation errors for RPCs and direct service calls. */
export function unwrapRecurringInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the rule details.',
    {
      fieldErrors: first,
    },
  )
}

export function parseRecurringInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapRecurringInput(schema.safeParse(input))
}

export function recurringValidator<T extends z.ZodType>(schema: T) {
  // Validate as a side effect and return the RAW input. Start treats a
  // `{ success, data }` return as a Standard-Schema result and hands the
  // handler the PARSED output; the handler's service call is the one
  // authoritative parse (defaults like currency: 'INR' apply THERE, and the
  // parsed-vs-raw shapes stay identical to the transactions feature).
  // Throwing here is safe: sessionMiddleware wraps the whole chain in
  // runProtected, so the AppError maps to a 400 with field errors.
  return (input: z.input<T>) => {
    const result = schema.safeParse(input)
    if (!result.success) return unwrapRecurringInput(result)
    return input
  }
}
