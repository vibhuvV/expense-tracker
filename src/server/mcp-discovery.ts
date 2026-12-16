import { auth } from './auth'

/** Pass the original RFC 9728 pathname to Better Auth's MCP discovery hook. */
export async function serveMcpDiscovery(request: Request) {
  const response = await auth.handler(request)
  response.headers.set('cache-control', 'no-store')
  return response
}
