/**
 * The only place in the codebase where `createServerFn` may be called (the
 * ESLint ban lands in task 0.8). Everything crossing the server boundary is
 * built here so that every server function gets, in order:
 *
 * 1. Zod validation via the standard validator adapter,
 * 2. the handler, with `requestId` from the global request middleware,
 * 3. error funnelling: `AppError` passes through with the request id
 *    attached; anything unexpected is logged (class only) and reduced to a
 *    generic message. The HTTP mapping itself happens once, in src/start.ts.
 *
 * SECURITY NOTE (Architecture §7): a route guard is UX, not authorization —
 * this factory is the security boundary of the app.
 */
import { createServerFn } from '@tanstack/react-start'
import type { Fetcher } from '@tanstack/react-start'
import { zodValidator } from '@tanstack/zod-adapter'
import type { zodValidatorAdapter } from '@tanstack/zod-adapter'
import { z } from 'zod'

import { AppError, NotImplementedError, UnexpectedError } from '../lib/errors'

export interface FnInput<
  TSchema extends z.ZodType | undefined = undefined,
  TResult = unknown,
> {
  /** Defaults to POST; reads must be explicit GETs — mutations are always POST. */
  method?: 'GET' | 'POST'
  schema?: TSchema
  handler: (input: {
    data: HandlerData<TSchema>
    requestId: string
  }) => TResult | Promise<TResult>
}

type HandlerData<TSchema extends z.ZodType | undefined> =
  TSchema extends z.ZodType ? z.output<TSchema> : undefined

/** Declared contract of the factories; the builder body casts once, below. */
type FnFactory = <
  TSchema extends z.ZodType | undefined = undefined,
  TResult = unknown,
>(
  input: FnInput<TSchema, TResult>,
) => Fetcher<undefined, zodValidatorAdapter<NonNullable<TSchema>>, TResult>

// No-schema functions still run through the validator (z.unknown()), so the
// builder chain is uniform for the Start compiler in every environment.
const fallbackSchema = z.unknown()

function build<TSchema extends z.ZodType | undefined, TResult>(
  input: FnInput<TSchema, TResult>,
  handler: FnInput<TSchema, TResult>['handler'] = input.handler,
): Fetcher<undefined, zodValidatorAdapter<NonNullable<TSchema>>, TResult> {
  // Typed loosely at this one point: the builder's ValidateSerializable check
  // cannot prove anything about a generic TResult. The public contract is the
  // FnFactory type above; the value is cast back to it on return.
  const builder = createServerFn({ method: input.method ?? 'POST' }).validator(
    zodValidator(input.schema ?? fallbackSchema),
  ) as unknown as { handler: (fn: unknown) => unknown }
  return builder.handler(
    async ({ data, context }: { data: unknown; context: unknown }) => {
      const requestId =
        (context as { requestId?: string } | undefined)?.requestId ?? 'unknown'
      try {
        return await handler({ data: data as HandlerData<TSchema>, requestId })
      } catch (error) {
        if (error instanceof AppError) {
          error.requestId = requestId
          throw error
        }
        if (error instanceof NotImplementedError) throw error
        // Unexpected: logged here (class + request id, never the message or
        // stack); the request middleware maps it to the generic 500 JSON.
        throw new UnexpectedError(error, requestId)
      }
    },
  ) as Fetcher<undefined, zodValidatorAdapter<NonNullable<TSchema>>, TResult>
}

/**
 * Server function without a session. Per Architecture §7 only `getSession`
 * may use this — everything else must be `protectedFn()`.
 */
export const publicFn: FnFactory = (input) => build(input)

/**
 * STUB — Phase 1 task 1.5 replaces this with the real boundary:
 * session middleware → 401 `AppError('UNAUTHORIZED')` → recurring freshness
 * guard → handler receives `context.scope` (`{ userId }`).
 * Until then, invoking a protected function always fails with 501.
 */
export const protectedFn: FnFactory = (input) =>
  build(input, () => {
    throw new NotImplementedError(
      'Protected server functions are not wired to sessions yet (Phase 1, task 1.5)',
    )
  })
