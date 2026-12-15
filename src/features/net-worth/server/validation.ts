import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/** Use the same friendly validation errors for RPCs and direct calls. */
export function unwrapNetWorthInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the details.',
    {
      fieldErrors: first,
    },
  )
}

export function parseNetWorthInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapNetWorthInput(schema.safeParse(input))
}

export function netWorthValidator<T extends z.ZodType>(schema: T) {
  // Validate as a side effect and return the RAW input. Start treats a
  // `{ success, data }` return as a Standard-Schema result and hands the
  // handler the PARSED output — which would DOUBLE-PARSE the balance (the
  // paise number fails the raw-string schema). The handler passes the raw
  // input to the service, whose parse is the one authoritative transform
  // (same contract as budgets/transactions/recurring).
  return (input: z.input<T>) => {
    const result = schema.safeParse(input)
    if (!result.success) return unwrapNetWorthInput(result)
    return input
  }
}
