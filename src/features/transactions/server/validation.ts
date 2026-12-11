import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/** Use the same friendly validation errors for RPCs and direct service calls. */
export function unwrapTransactionInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the transaction details.',
    {
      fieldErrors: first,
    },
  )
}

export function parseTransactionInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapTransactionInput(schema.safeParse(input))
}

export function transactionValidator<T extends z.ZodType>(schema: T) {
  // Validate as a side effect and return the RAW input. Start treats a
  // `{ success, data }` return as a Standard-Schema result and hands the
  // handler the PARSED output — with this schema's transforms applied
  // (amount string → paise number), which would then fail the handler's
  // authoritative re-parse. Throwing here is safe: sessionMiddleware wraps
  // the whole chain in runProtected, so the AppError maps to a 400 with
  // field errors just like handler errors.
  return (input: z.input<T>) => {
    const result = schema.safeParse(input)
    if (!result.success) return unwrapTransactionInput(result)
    return input
  }
}
