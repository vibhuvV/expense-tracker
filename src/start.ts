/**
 * Global middleware (Architecture §2 and §7): the request-hardening layer
 * every response passes through — security headers, CSRF, request ids, error
 * mapping and request logging.
 *
 * The server-side callbacks below are extracted out of the client bundle by
 * the TanStack Start compiler (`.server()` calls are stripped client-side),
 * so only framework imports remain in client code.
 */
import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from '@tanstack/react-start'

import { toClientError } from './lib/errors'
import { logger } from './lib/logger'

// Boot-time env validation: importing src/lib/env parses and validates the
// environment once, at server start (it runs for the SSR bundle only — the
// client build statically replaces import.meta.env.SSR with false and drops
// this branch, so the module never reaches the browser). An invalid variable
// throws a named error and refuses the start.
if (import.meta.env.SSR) {
  void import('./lib/env')
}

/**
 * Content-Security-Policy.
 * - `default-src 'self'`: the app loads everything from its own origin.
 * - `script-src 'unsafe-inline'`: TanStack Start streams the dehydrated
 *   router/query payload and head tags as inline scripts on every SSR
 *   response; nonce-based hashes are a Phase 9 hardening question.
 * - `script-src 'unsafe-eval'` + `connect-src ws:` are DEV ONLY (Vite HMR and
 *   React refresh). Production drops both.
 * - `style-src 'unsafe-inline'`: Tailwind injects a <style> tag in dev and
 *   daisyUI themes are set via inline style attributes.
 * - `img-src data:`: inline SVG placeholders; no remote images in iteration 1.
 */
function contentSecurityPolicy(isDev: boolean): string {
  return [
    "default-src 'self'",
    isDev
      ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
      : "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    isDev ? "connect-src 'self' ws:" : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

function applySecurityHeaders(headers: Headers): void {
  const isDev = process.env.NODE_ENV !== 'production'
  headers.set('Content-Security-Policy', contentSecurityPolicy(isDev))
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('X-Frame-Options', 'DENY')
  // Minimal allow-list: the app needs none of these capabilities.
  headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=()',
  )
  // HSTS makes sense only once HTTPS is guaranteed (Phase 9 deployment).
  if (!isDev) {
    headers.set(
      'Strict-Transport-Security',
      'max-age=15552000; includeSubDomains',
    )
  }
}

/**
 * Cache-control hook point. Phase 1 (task 1.5) adds the session middleware,
 * which contributes `context.session`; that value lands in the accumulated
 * context this middleware sees after `next()` resolves, and authenticated
 * responses must then be `Cache-Control: no-store`.
 */
function isAuthenticated(_context: unknown): boolean {
  return false // Phase 0 placeholder — no session middleware yet.
}

/**
 * Outermost request middleware: request id → (CSRF → handler) → headers,
 * error mapping, logging. CSRF sits inside so its rejection responses also
 * carry the security headers and appear in the request log.
 */
const requestHardening = createMiddleware().server(
  async ({ next, handlerType }) => {
    const requestId = crypto.randomUUID()
    const startedAtMs = performance.now()

    // Every request passes through a validated environment: the import is a
    // cached module lookup after the first call, and its thrown error (named
    // variable, clear message) maps to the generic 500 below.
    await import('./lib/env')

    let result
    try {
      result = await next({ context: { requestId } })
    } catch (error) {
      if (error instanceof Response) throw error
      if (handlerType !== 'serverFn') {
        // Page/SSR errors render through the router's error boundary — re-throw
        // untouched; the framework logs them.
        throw error
      }
      // Server functions become `{ code, message, requestId }` JSON with the
      // mapped status (AppError) or a generic 500 whose real cause is only in
      // the server log. The client-side fetcher re-throws this Response
      // (`X-TSS-Raw-Response: thrown`), so callers always catch, never parse.
      const mapped = toClientError(error, requestId)
      throw new Response(JSON.stringify(mapped.body), {
        status: mapped.status,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      })
    }

    const { response } = result
    applySecurityHeaders(response.headers)
    if (isAuthenticated(result.context)) {
      response.headers.set('Cache-Control', 'no-store')
    }
    logger.request(requestId, result.pathname, performance.now() - startedAtMs)
    return result
  },
)

// Cross-site server-function calls are rejected (Architecture §7). Server
// routes and the app router are excluded — auth endpoints enforce origins
// themselves in Phase 1.
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === 'serverFn',
})

export const startInstance = createStart(() => ({
  requestMiddleware: [requestHardening, csrfMiddleware],
}))
