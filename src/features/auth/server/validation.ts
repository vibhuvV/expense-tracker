import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/** Use the same friendly validation errors for RPCs and direct service calls. */
export function unwrapAuthInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the profile details.',
    {
      fieldErrors: first,
    },
  )
}

export function parseAuthInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapAuthInput(schema.safeParse(input))
}

export function authValidator<T extends z.ZodType>(schema: T) {
  // Validate as a side effect and return the RAW input; the service's parse
  // is the one authoritative validation (same contract as the transactions
  // and recurring features — see their validators for the Start-unwrapping
  // rationale).
  return (input: z.input<T>) => {
    const result = schema.safeParse(input)
    if (!result.success) return unwrapAuthInput(result)
    return input
  }
}
