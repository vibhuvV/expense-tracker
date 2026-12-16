/**
 * The MCP tool surface (docs/MCP_IMPLEMENTATION_PLAN.md step 1) — tool
 * registration and input-shape glue. The /mcp route stays thin: it wires
 * auth (requireMcpAuth) and hands requests to the handler built here.
 *
 * This module is SERVER-ONLY: the route imports it dynamically (like the
 * cron route), so nothing here can leak into a client graph. Within the
 * server graph static imports are fine.
 *
 * Stateless on purpose: `createMcpHandler` builds one McpServer per request
 * (the factory runs per HTTP request), and `legacy: 'reject'` +
 * `responseMode: 'json'` serve only the 2026-07-28 protocol with plain JSON
 * responses — no SSE sessions, nothing held between requests, so any Vercel
 * instance can answer any call.
 */
import {
  createMcpHandler,
  McpServer,
  type McpHttpHandler,
} from '@modelcontextprotocol/server'

import { NotImplementedError, AppError } from '../../../lib/errors'
import { logger } from '../../../lib/logger'
import { DEFAULT_TIME_ZONE } from '../../../lib/dates'
import { DEFAULT_DATE_FORMAT } from '../../auth/contracts'
import { addTransactionInput } from '../schema'

const SERVER_INFO = { name: 'expense-tracker', version: '1.0.0' } as const

/** A tool result that reports an error to the model (SDK v2 semantics). */
function toolError(message: string) {
  return {
    content: [{ type: 'text' as const, text: message }],
    isError: true,
  }
}

/** One fresh server instance per request, with the single tool registered. */
function buildMcpServer(): McpServer {
  const server = new McpServer(SERVER_INFO)
  server.registerTool(
    'add_transaction',
    {
      title: 'Add a transaction',
      description:
        'Save ONE expense or income entry for the linked account. ' +
        'amount is a plain INR string like "450.50". date accepts an ISO ' +
        'YYYY-MM-DD day, "today" (default) or "yesterday", resolved in the ' +
        "user's timezone. category is a name that must match one of the " +
        "user's active categories of the given kind. Reuse requestId when " +
        'retrying the same intended entry; use a fresh one for a new entry. ' +
        'Ask for missing or ambiguous information instead of guessing.',
      inputSchema: addTransactionInput,
      // ChatGPT reads this hint to decide whether a call writes (MCP
      // research: tools without readOnlyHint are treated as writes).
      annotations: { readOnlyHint: false },
    },
    async (args, ctx) => {
      const { env } = await import('../../../lib/env')
      // Release gate: discovery and account linking work while writes are
      // disabled; a tool call answers with an explicit error result and
      // nothing touches the database.
      if (!env.mcpWritesEnabled) {
        return toolError(
          'Saving is temporarily unavailable. Your entry was NOT saved — ' +
            'please try again later and reuse the same requestId for this ' +
            'intended entry.',
        )
      }
      // The verified access token's subject, stamped by the route's auth
      // gate. Tool input can never name a user (strictObject rejects ids).
      const userId = ctx.http?.authInfo?.extra?.sub
      if (typeof userId !== 'string' || userId === '') {
        // Unreachable behind requireMcpAuth; defensive so a wiring
        // regression can never attempt an unscoped write.
        return toolError('This call is not authorized to save entries.')
      }
      // One line, id + action only (logger redaction rules: no amounts,
      // notes, tokens or emails).
      try {
        const { saveMcpTransaction } = await import('./service')
        const receipt = await saveMcpTransaction(
          { userId },
          args,
          new Date(),
          DEFAULT_TIME_ZONE,
          DEFAULT_DATE_FORMAT,
        )
        logger.info('mcp add_transaction saved', userId)
        return {
          content: [
            {
              type: 'text',
              text: `Saved ${receipt.kind} ${receipt.amountDisplay} in ${receipt.category} on ${receipt.dateDisplay} (id ${receipt.savedId}).`,
            },
          ],
          structuredContent: { ...receipt },
        }
      } catch (error) {
        logger.info('mcp add_transaction rejected', userId)
        // AppError messages are user-readable by contract; the not-yet-
        // wired stub answers with its own explicit message. Anything else
        // stays generic so internals never reach the model's context.
        const message =
          error instanceof AppError || error instanceof NotImplementedError
            ? error.message
            : 'The entry could not be saved. Nothing was written — please try again.'
        return toolError(message)
      }
    },
  )
  return server
}

/**
 * The web-standard fetch handler for POST /mcp. Built per request by the
 * route (the route owns the auth gate and the dynamic server-only imports).
 */
export function createMcpFetchHandler(): McpHttpHandler {
  return createMcpHandler(() => buildMcpServer(), {
    // Only the 2026-07-28 stateless protocol; 2025-era traffic is rejected
    // with the supported-revisions error (legacy-classified notifications
    // are acknowledged and dropped).
    legacy: 'reject',
    // Plain JSON responses — mid-call notifications are dropped, which is
    // exactly the stateless shape we want; no SSE session is ever opened.
    responseMode: 'json',
  })
}
