import { expect, test, vi } from 'vitest'

import { sessionMiddleware } from '../../src/server/server-fn'

vi.mock('../../src/server/auth', () => ({
  auth: {
    api: {
      getSession: () =>
        Promise.reject(
          new Error('Database connection failed', {
            cause: new Error('private database detail'),
          }),
        ),
    },
  },
}))

vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('http://localhost'),
  setResponseHeader: vi.fn(),
}))

test('a session-store failure stops the handler and returns a sanitized response', async () => {
  const middleware = sessionMiddleware.options.server!
  const next = vi.fn()
  const result = await Promise.resolve()
    .then(() =>
      middleware({
        context: { requestId: 'request-from-start' },
        next,
      } as unknown as Parameters<typeof middleware>[0]),
    )
    .catch((error: unknown) => error)

  expect(next).not.toHaveBeenCalled()
  expect(result).toBeInstanceOf(Response)
  if (!(result instanceof Response)) throw new Error('Expected a Response')
  expect(result.status).toBe(500)
  expect(result.headers.get('cache-control')).toBe('no-store')
  expect(await result.json()).toEqual({
    code: 'INTERNAL',
    message: 'Something went wrong on our side. Please try again.',
    requestId: 'request-from-start',
  })
})
