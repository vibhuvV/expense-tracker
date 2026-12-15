import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/**
 * Target for the phase-8 history/Trash functions (task 8.5): one budget
 * ROW id. Input schemas conventionally live in ../schema — this one is
 * defined here because task 8.5's file set covers server/ only; move it
 * next to its siblings when schema.ts is next edited.
 */
export const budgetIdInput = z.strictObject({ id: z.uuid() })
export type BudgetIdInput = z.infer<typeof budgetIdInput>

/** Use the same friendly validation errors for RPCs and direct calls. */
export function unwrapBudgetInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the budget details.',
    {
      fieldErrors: first,
    },
  )
}

export function parseBudgetInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapBudgetInput(schema.safeParse(input))
}

export function budgetValidator<T extends z.ZodType>(schema: T) {
  // Validate as a side effect and return the RAW input. Start treats a
  // `{ success, data }` return as a Standard-Schema result and hands the
  // handler the PARSED output — which would DOUBLE-PARSE the amount (the
  // paise number fails the raw-string schema). The handler passes the raw
  // input to the service, whose parse is the one authoritative transform
  // (same contract as transactions/recurring).
  return (input: z.input<T>) => {
    const result = schema.safeParse(input)
    if (!result.success) return unwrapBudgetInput(result)
    return input
  }
}
