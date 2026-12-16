import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute(
  '/.well-known/oauth-protected-resource/mcp',
)({
  server: {
    handlers: {
      ANY: async ({ request }) => {
        const { serveMcpDiscovery } = await import('../server/mcp-discovery')
        return serveMcpDiscovery(request)
      },
    },
  },
})
