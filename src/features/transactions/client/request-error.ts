import { z } from 'zod'

const publicError = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string(),
  fieldErrors: z.record(z.string(), z.string()).optional(),
})

/** Start throws the mapped Response. Do not display arbitrary transport errors. */
export async function readTransactionError(error: unknown, fallback: string) {
  if (error instanceof Response) {
    try {
      const parsed = publicError.safeParse(await error.json())
      if (parsed.success) {
        return {
          message: parsed.data.message,
          fields: parsed.data.fieldErrors ?? {},
        }
      }
    } catch {
      // Non-JSON responses and network failures use the same safe fallback.
    }
  }
  return { message: fallback, fields: {} as Record<string, string> }
}
