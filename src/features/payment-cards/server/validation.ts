import type { z } from 'zod'
import { AppError } from '../../../lib/errors'

export function parseCardInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  const result = schema.safeParse(input)
  if (result.success) return result.data
  const fieldErrors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const field = issue.path[0]
    if (typeof field === 'string') fieldErrors[field] ??= issue.message
  }
  throw new AppError('VALIDATION', 'Please check the card details.', {
    fieldErrors,
  })
}

// Keep the raw amount strings for the service's authoritative parse.
export function cardValidator<T extends z.ZodType>(schema: T) {
  return (input: z.input<T>) => {
    parseCardInput(schema, input)
    return input
  }
}
