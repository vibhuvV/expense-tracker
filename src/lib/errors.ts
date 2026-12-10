/**
 * Application errors (Architecture §9). `AppError` is the only error type a
 * service may throw on purpose; its codes map to fixed HTTP statuses. The
 * request middleware in src/start.ts turns thrown errors into a
 * `{ code, message, requestId }` JSON body with the right status; unexpected
 * errors never expose their message or stack to the client.
 */
import { logger } from './logger'

export const APP_ERROR_CODES = [
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION',
  'CONFLICT',
  'RATE_LIMITED',
] as const

export type AppErrorCode = (typeof APP_ERROR_CODES)[number]

const HTTP_STATUS: Record<AppErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  CONFLICT: 409,
  RATE_LIMITED: 429,
}

export interface AppErrorOptions {
  /** Per-field messages for forms (`VALIDATION`), shown inline by the UI. */
  fieldErrors?: Record<string, string>
}

export class AppError extends Error {
  readonly code: AppErrorCode
  readonly status: number
  readonly fieldErrors?: Record<string, string>
  /** Set by the server-function wrapper so support can trace the request. */
  requestId?: string

  constructor(code: AppErrorCode, message: string, options?: AppErrorOptions) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.status = HTTP_STATUS[code]
    this.fieldErrors = options?.fieldErrors
  }
}

export const GENERIC_500_MESSAGE =
  'Something went wrong on our side. Please try again.'

/**
 * Raised by the server-function factory for anything an `AppError` did not
 * intend to throw. The original error stays in `cause` (server logs get the
 * class via the logger); the client only ever sees `GENERIC_500_MESSAGE`.
 */
export class UnexpectedError extends Error {
  readonly status = 500
  readonly requestId: string

  constructor(cause: unknown, requestId: string) {
    super(GENERIC_500_MESSAGE, { cause })
    this.name = 'UnexpectedError'
    this.requestId = requestId
    logger.error('unexpected_error', {
      requestId,
      errorClass: cause instanceof Error ? cause.name : typeof cause,
    })
  }
}

/**
 * Raised when code runs a server function that is not wired to its real
 * behaviour yet (e.g. the Phase 0 `protectedFn` stub). Mapped to 501 so it
 * can never be mistaken for a real application error.
 */
export class NotImplementedError extends Error {
  readonly status = 501

  constructor(message = 'Not implemented yet') {
    super(message)
    this.name = 'NotImplementedError'
  }
}

export interface ClientErrorBody {
  code: string
  message: string
  requestId: string
  fieldErrors?: Record<string, string>
}

export interface ClientError {
  status: number
  body: ClientErrorBody
}

/**
 * Maps any thrown error to what the client may see. Unknown errors become a
 * generic 500 message; the real error (class only) is logged with the request
 * id and never leaves the server.
 */
export function toClientError(error: unknown, requestId: string): ClientError {
  if (error instanceof AppError) {
    return {
      status: error.status,
      body: {
        code: error.code,
        message: error.message,
        requestId,
        ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
      },
    }
  }
  if (error instanceof NotImplementedError) {
    return {
      status: error.status,
      body: { code: 'NOT_IMPLEMENTED', message: error.message, requestId },
    }
  }
  if (!(error instanceof UnexpectedError)) {
    // Logs the error class with the request id; message and stack stay local.
    new UnexpectedError(error, requestId)
  }
  return {
    status: 500,
    body: { code: 'INTERNAL', message: GENERIC_500_MESSAGE, requestId },
  }
}
