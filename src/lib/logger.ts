/**
 * Thin structured logger (Architecture §9). Wraps the console with levels and
 * a request id; there is deliberately no log-anything API.
 *
 * Redaction rules (audit-checked every phase):
 * - NEVER log: amounts, notes, emails, tokens, passwords, secret values,
 *   request/response bodies, stack traces of errors shown to users.
 * - ALLOWED: user id, action, route, duration, error class, request id.
 * Callers pass only allow-listed metadata; this module never serialises
 * arbitrary objects, so a mistake here stays a compile-time argument error.
 */

type Level = 'debug' | 'info' | 'warn' | 'error'

export interface ErrorMeta {
  requestId?: string
  /** Error class only (`err.name`) — never the message, which can carry data. */
  errorClass?: string
}

function write(level: Level, message: string, requestId?: string): void {
  const prefix = `[${level}]${requestId ? ` [req:${requestId}]` : ''}`
  const line = `${prefix} ${message}`
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

export const logger = {
  debug(message: string, requestId?: string): void {
    if (
      typeof process !== 'undefined' &&
      process.env.NODE_ENV !== 'production'
    ) {
      write('debug', message, requestId)
    }
  },
  info(message: string, requestId?: string): void {
    write('info', message, requestId)
  },
  warn(message: string, requestId?: string): void {
    write('warn', message, requestId)
  },
  error(message: string, meta?: ErrorMeta): void {
    const suffix = meta?.errorClass ? ` errorClass=${meta.errorClass}` : ''
    write('error', `${message}${suffix}`, meta?.requestId)
  },
  /** One line per request: route and duration only. */
  request(requestId: string, route: string, durationMs: number): void {
    write('info', `${route} ${Math.round(durationMs)}ms`, requestId)
  },
}
