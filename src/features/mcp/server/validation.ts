import { z } from 'zod'

import { AppError } from '../../../lib/errors'

/** Use the same friendly validation errors for tool calls and direct calls. */
export function unwrapMcpInput<T>(result: z.ZodSafeParseResult<T>): T {
  if (result.success) return result.data
  const { fieldErrors, formErrors } = z.flattenError(result.error)
  const first: Record<string, string> = {}
  for (const [field, messages] of Object.entries(fieldErrors)) {
    const message = (messages as string[] | undefined)?.[0]
    if (message) first[field] = message
  }
  throw new AppError(
    'VALIDATION',
    formErrors[0] ?? 'Please check the request details.',
    {
      fieldErrors: first,
    },
  )
}

export function parseMcpInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> {
  return unwrapMcpInput(schema.safeParse(input))
}
