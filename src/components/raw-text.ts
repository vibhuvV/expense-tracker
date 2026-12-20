import { z } from 'zod'

/**
 * Validates RAW text with a contract field whose checks live inside its
 * transform — the shared money pipes in `lib/money-input.ts`
 * (`z.string().transform(parse)`). Their INPUT half is a bare `z.string()`,
 * so a form that validates against `.in` alone accepts anything. This runs
 * the whole pipe for its issues and re-raises them, with the contract's own
 * messages, on a plain string schema.
 *
 * The parsed value is never returned: the raw text stays in the form and
 * travels to the server untouched, which owns the one authoritative parse
 * (ADR-0005). The output equals the input, so a standard-schema validator
 * can never rewrite the form's values.
 */
export function rawTextInput(field: z.ZodType<unknown, string>) {
  return z.string().superRefine((value, ctx) => {
    const result = field.safeParse(value)
    if (result.success) return
    for (const issue of result.error.issues) {
      ctx.addIssue({
        code: 'custom',
        message: issue.message,
        path: issue.path,
      })
    }
  })
}
