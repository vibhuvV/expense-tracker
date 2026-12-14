import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/** Use the same friendly validation errors for RPCs and direct calls. */
export function unwrapInsightsInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the selected month.',
    {
      fieldErrors: first,
    },
  )
}

export function parseInsightsInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapInsightsInput(schema.safeParse(input))
}

export function insightsValidator<T extends z.ZodType>(schema: T) {
  // Validate as a side effect and return the RAW input. Start treats a
  // `{ success, data }` return as a Standard-Schema result and hands the
  // handler the PARSED output; the handler's query call is the one
  // authoritative parse (the month default applies THERE). Throwing here is
  // safe: sessionMiddleware wraps the whole chain in runProtected, so the
  // AppError maps to a 400 with field errors.
  return (input: z.input<T>) => {
    const result = schema.safeParse(input)
    if (!result.success) return unwrapInsightsInput(result)
    return input
  }
}
