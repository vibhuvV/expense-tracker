/**
 * TanStack Form collects validator errors as raw strings or Standard Schema
 * issue objects (the zod-adapter path). This reduces either shape to the
 * first human-readable message for display.
 */
export function firstErrorMessage(
  errors: ReadonlyArray<unknown>,
): string | undefined {
  for (const error of errors) {
    if (typeof error === 'string' && error !== '') return error
    if (
      error &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string' &&
      error.message !== ''
    ) {
      return error.message
    }
  }
  return undefined
}
