/**
 * The MCP tool surface (docs/MCP_IMPLEMENTATION_PLAN.md steps 1–3) — tool
 * registration and input-shape glue. The /mcp route stays thin: it wires
 * auth (requireMcpAuth), the grant/rate-limit gates and the per-tool scope
 * check, then hands the request to the handler built here.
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

import { AppError } from '../../../lib/errors'
import { logger } from '../../../lib/logger'
import { formatMoney } from '../../../lib/money'
import {
  addTransactionInput,
  addTransactionsBulkInput,
  MAX_MCP_BATCH_SIZE,
  dashboardSummaryInput,
  getTransactionsInput,
  listPaymentAccountsInput,
  updateTransactionPaymentInput,
  updateTransactionPaymentsBulkInput,
  previewPaymentRepairInput,
  applyPaymentRepairInput,
} from '../schema'

const SERVER_INFO = { name: 'expense-tracker', version: '1.0.0' } as const

/**
 * The scope each tool needs (plan step 3, amended). The ROUTE enforces this
 * against the verified token's scope claim and raises the RFC 6750
 * step-up challenge; the handlers below re-check defensively so a wiring
 * regression can never expose account data. Card details and edits require
 * separate grants from the original transaction read and create grants.
 */
export const TOOL_REQUIRED_SCOPES = {
  add_transaction: ['transactions:create'],
  add_transactions_bulk: ['transactions:create'],
  get_transactions: ['transactions:read'],
  get_dashboard_summary: ['transactions:read'],
  list_payment_accounts: ['cards:read'],
  update_transaction_payment: ['transactions:edit', 'cards:read'],
  update_transaction_payments_bulk: ['transactions:edit', 'cards:read'],
  preview_transaction_payment_repair: ['transactions:edit', 'cards:read'],
  apply_transaction_payment_repair: ['transactions:edit', 'cards:read'],
} as const satisfies Record<string, readonly string[]>

// ChatGPT reads these declarations from tools/list before requesting consent.
function oauthMetadata(name: keyof typeof TOOL_REQUIRED_SCOPES) {
  return {
    securitySchemes: [{ type: 'oauth2', scopes: TOOL_REQUIRED_SCOPES[name] }],
  }
}

/** A tool result that reports an error to the model (SDK v2 semantics). */
function toolError(message: string) {
  return {
    content: [{ type: 'text' as const, text: message }],
    isError: true,
  }
}

/** The verified subject stamped by the route (never present in tool input). */
function subjectOf(ctx: unknown): string | undefined {
  const authInfo = (
    ctx as { http?: { authInfo?: { extra?: { sub?: unknown } } } }
  ).http?.authInfo
  const sub = authInfo?.extra?.sub
  return typeof sub === 'string' && sub !== '' ? sub : undefined
}

/** The verified scopes stamped by the route (empty when absent). */
function scopesOf(ctx: unknown): string[] {
  const scopes = (ctx as { http?: { authInfo?: { scopes?: unknown } } }).http
    ?.authInfo?.scopes
  return Array.isArray(scopes)
    ? scopes.filter((s): s is string => typeof s === 'string')
    : []
}

/**
 * Defensive per-tool scope check behind the route's challenge gate: a
 * handler whose token lacks the tool's scope answers a tool error (never
 * account data, never a write). The route turns the same situation into a
 * 403 step-up challenge before dispatch.
 */
function handlerHasScope(
  ctx: unknown,
  tool: keyof typeof TOOL_REQUIRED_SCOPES,
): boolean {
  const granted = new Set(scopesOf(ctx))
  return TOOL_REQUIRED_SCOPES[tool].every((scope) => granted.has(scope))
}

/** One shared error mapper: AppError messages are user-readable by contract;
 * anything else stays generic so internals never reach the model context. */
function errorResult(error: unknown, userId: string, action: string) {
  logger.info(`mcp ${action} rejected for user ${userId}`)
  const message =
    error instanceof AppError
      ? error.message
      : 'The request could not be completed. Nothing was written — please try again.'
  return toolError(message)
}

/** One fresh server instance per request, with the tools registered. */
function buildMcpServer(): McpServer {
  const server = new McpServer(SERVER_INFO)
  server.registerTool(
    'add_transaction',
    {
      _meta: oauthMetadata('add_transaction'),
      title: 'Add a transaction',
      description:
        'Save ONE expense or income entry for the linked account. ' +
        'For SIPs and investment contributions use kind "expense" and confirm the exact investment category with the user. The saved reportingClassification follows app settings. ' +
        'amount is a plain INR string like "450.50". date accepts an ISO ' +
        'YYYY-MM-DD day, "today" (default) or "yesterday", resolved in the ' +
        "user's timezone. category is a name that must match one of the " +
        "user's active categories of the given kind exactly (case does not " +
        'matter). Reuse requestId when retrying the same intended entry; ' +
        'use a fresh one for a new entry. Ask for missing or ambiguous ' +
        'information instead of guessing.',
      inputSchema: addTransactionInput,
      // ChatGPT reads this hint to decide whether a call writes (MCP
      // research: tools without readOnlyHint are treated as writes). The
      // read tools below are the opposite — explicit true.
      annotations: { readOnlyHint: false },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (userId === undefined || !handlerHasScope(ctx, 'add_transaction')) {
        return toolError('This call is not authorized to save entries.')
      }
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
      try {
        const { saveMcpTransaction } = await import('./service')
        const receipt = await saveMcpTransaction({ userId }, args, new Date())
        logger.info(`mcp add_transaction saved for user ${userId}`)
        return {
          content: [
            {
              type: 'text',
              text: `Saved ${receipt.kind} (${receipt.reportingClassification}) ${receipt.amountDisplay} in ${receipt.category} on ${receipt.dateDisplay} (id ${receipt.savedId}).${receipt.duplicated ? ' This was a retry — the original entry stands, nothing new was written.' : ''}`,
            },
          ],
          structuredContent: { ...receipt },
        }
      } catch (error) {
        return errorResult(error, userId, 'add_transaction')
      }
    },
  )
  server.registerTool(
    'add_transactions_bulk',
    {
      _meta: oauthMetadata('add_transactions_bulk'),
      title: 'Add transactions in bulk',
      description:
        `Save 1 to ${MAX_MCP_BATCH_SIZE} expenses or income entries for the linked account in one call. ` +
        'Use kind "expense" for investment contributions. Confirm missing or ambiguous categories before saving. Receipts include reportingClassification. ' +
        'Each item follows add_transaction, with a plain INR amount string, an exact active category name, ' +
        'and an ISO date, "today" (default), or "yesterday". Give each intended entry a distinct UUID requestId ' +
        'and reuse it with the same details on retry. Receipts are returned in input order. ' +
        'If any entry fails, the batch saves no new entries. Ask for missing or ambiguous information.',
      inputSchema: addTransactionsBulkInput,
      annotations: { readOnlyHint: false },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (
        userId === undefined ||
        !handlerHasScope(ctx, 'add_transactions_bulk')
      ) {
        return toolError('This call is not authorized to save entries.')
      }
      const { env } = await import('../../../lib/env')
      if (!env.mcpWritesEnabled) {
        return toolError(
          'Saving is temporarily unavailable. Please try again later with the same requestIds.',
        )
      }
      try {
        const { saveMcpTransactionsBulk } = await import('./service')
        const receipts = await saveMcpTransactionsBulk(
          { userId },
          args,
          new Date(),
        )
        const saved = receipts.filter((receipt) => !receipt.duplicated).length
        const replayed = receipts.length - saved
        logger.info(`mcp add_transactions_bulk completed for user ${userId}`)
        return {
          content: [
            {
              type: 'text',
              text: `New transactions saved: ${saved}. Previously saved: ${replayed}.`,
            },
          ],
          structuredContent: { receipts },
        }
      } catch (error) {
        return errorResult(error, userId, 'add_transactions_bulk')
      }
    },
  )
  server.registerTool(
    'get_transactions',
    {
      _meta: oauthMetadata('get_transactions'),
      title: 'Read transactions',
      description:
        'Read saved transactions for the linked account with optional ' +
        'filters: reportingClassification ("spending" excludes classified investments, "investment" selects contributions and their refunds), ' +
        'kind ("expense", "income" or "transfer"), paymentMethod ' +
        '("cash_bank", "card" or "unknown"), from/to (inclusive ISO ' +
        'YYYY-MM-DD days), category (exact name of an ACTIVE category — ' +
        'case does not matter; if the kind is omitted and two active ' +
        'categories share the name, disambiguate with kind), q (case- ' +
        'insensitive text across notes, category and tags, at most 100 ' +
        'characters), amountMin/amountMax (plain INR strings, inclusive). ' +
        'Each row carries amountMinor (always positive), isRefund and ' +
        'signedAmountMinor (negative for a refund, otherwise the stored ' +
        'amount) — sum signedAmountMinor over expense rows to reconcile a ' +
        'paginated list against the dashboard figures. ' +
        'Expense-kind rows can include investments. Use get_dashboard_summary to check whether separate investment reporting is enabled. ' +
        'limit defaults to 10 and caps at 25. Page with cursor: pass the ' +
        "previous result's nextCursor back verbatim.",
      inputSchema: getTransactionsInput,
      annotations: { readOnlyHint: true },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (userId === undefined || !handlerHasScope(ctx, 'get_transactions')) {
        return toolError('This call is not authorized to read transactions.')
      }
      try {
        const { getMcpTransactions } = await import('./service')
        const page = await getMcpTransactions(
          { userId },
          args,
          scopesOf(ctx).includes('cards:read'),
        )
        logger.info(`mcp get_transactions read for user ${userId}`)
        const lines = page.items.map(
          (entry) =>
            `${entry.dateDisplay} (${entry.date}) ${entry.isRefund ? 'refund' : entry.kind === 'transfer' ? 'card repayment' : entry.kind} ${entry.amountDisplay}${entry.kind === 'expense' ? ` [${entry.reportingClassification}]` : ''}${entry.category ? ` in ${entry.category}` : ''}${entry.tags.length > 0 ? ` tags: ${entry.tags.join(', ')}` : ''}${entry.notes ? ` notes: ${entry.notes}` : ''} (id ${entry.id})`,
        )
        const text =
          page.items.length === 0
            ? 'No transactions match these filters.'
            : `${lines.join('\n')}${page.nextCursor ? `\nMore pages available — pass cursor "${page.nextCursor}" to continue.` : '\nEnd of results.'}`
        return {
          content: [{ type: 'text', text }],
          structuredContent: { ...page },
        }
      } catch (error) {
        return errorResult(error, userId, 'get_transactions')
      }
    },
  )
  server.registerTool(
    'get_dashboard_summary',
    {
      _meta: oauthMetadata('get_dashboard_summary'),
      title: 'Read the dashboard summary',
      description:
        'Read the dashboard aggregates the linked account sees for one ' +
        'month: last-seven-days spending, month income, expenses, investment contributions, net savings, income after spending and investments (net savings minus contributions — money left before goals and upcoming bills, not an account balance; empty unless separate investment reporting is on), savings rate, recorded Cash & Bank flow and completeness, budget ' +
        'statuses with a plain-language reason for each, budget coverage, savings-goal progress and the financial health score. ' +
        "A budget status is ok, warning (80% or more used), at_limit (exactly 100% used — paid to the limit, not an overrun) or over; budgetCoverage says how much of the month's spending has a budget. " +
        'Budgets count consumption only: investment contributions and card repayments are never counted. ' +
        'month is optional (YYYY-MM) and defaults to the CURRENT month in ' +
        "the user's timezone; the health score always covers the current " +
        'month, exactly like the dashboard card. Contributions are recorded transactions and do not measure portfolio performance.',
      inputSchema: dashboardSummaryInput,
      annotations: { readOnlyHint: true },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (
        userId === undefined ||
        !handlerHasScope(ctx, 'get_dashboard_summary')
      ) {
        return toolError(
          'This call is not authorized to read the dashboard summary.',
        )
      }
      try {
        const { getMcpDashboardSummary } = await import('./service')
        const summary = await getMcpDashboardSummary(
          { userId },
          args,
          new Date(),
        )
        logger.info(`mcp get_dashboard_summary read for user ${userId}`)
        const joinRows = (
          rows: Array<{ amountDisplay: string; currency: string }>,
        ) =>
          rows.length === 0
            ? '0'
            : rows
                .map((row) => `${row.amountDisplay} (${row.currency})`)
                .join(', ')
        const text = [
          `Month ${summary.month} (today ${summary.today}, zone ${summary.timeZone})`,
          `Spending: today ${summary.spending.today.amountDisplay}, last 7 days ${summary.spending.lastSevenDays.amountDisplay}`,
          `Income ${joinRows(summary.income)}; expenses ${joinRows(summary.expenses)}; net savings ${joinRows(summary.net)}`,
          `Monthly investments ${joinRows(summary.investments)}. ${summary.investmentReporting ? 'Savings include contributions.' : 'Separate reporting is off. Expenses include contributions.'}`,
          ...(summary.investmentReporting
            ? [
                `Income after spending and investments ${joinRows(summary.incomeAfterSpendingAndInvestments)} — before goals and upcoming bills; not an account balance.`,
              ]
            : []),
          `Savings rate: ${summary.savingsRate.map(({ currency, rate }) => `${currency} ${rate === null ? 'unavailable' : Math.round(rate * 100) + '%'}`).join(', ') || 'unavailable'}`,
          ...summary.cashFlow.map(
            ({ amountDisplay, currency, unknownExpenseCount }) =>
              `Recorded Cash & Bank flow (${currency}) ${amountDisplay}${unknownExpenseCount ? ` (incomplete: ${unknownExpenseCount} unassigned expenses)` : ' (complete)'}`,
          ),
          summary.budgets.length === 0
            ? 'Budgets: none this month.'
            : // BUD-01: `text` is the period-aware line (rollover carry, annual
              // year-to-date pace); for monthly budgets it is exactly `reason`
              // (the fallback only covers a pre-BUD-01 row, never produced).
              `Budgets:\n${summary.budgets.map((b) => `- ${b.category}: ${b.spentDisplay} of ${b.budgetDisplay} (${b.status}), ${b.remainingDisplay} left. ${b.text ?? b.reason}`).join('\n')}`,
          // The share is printed only where one exists (spending, and no
          // net-refund month); the structured output keeps every amount.
          ...summary.budgetCoverage.flatMap(
            ({ currency, budgetedMinor, unbudgetedMinor, coveredPercent }) =>
              coveredPercent === null
                ? []
                : [
                    `Budget coverage (${currency}): budgets cover ${Math.round(coveredPercent * 1000) / 10}% of this month's spending — ${formatMoney(budgetedMinor, currency)} budgeted${
                      // A fully covered month ends at "budgeted".
                      unbudgetedMinor > 0
                        ? `, ${formatMoney(unbudgetedMinor, currency)} with no budget`
                        : ''
                    }.`,
                  ],
          ),
          summary.goals.length === 0
            ? 'Goals: none yet.'
            : `Goals:\n${summary.goals.map((g) => `- ${g.name}: ${g.savedDisplay} of ${g.targetDisplay} (${Math.round(g.progressPercent * 100)}%, ${g.status})`).join('\n')}`,
          `Health score ${summary.healthScore.total}/100: ${summary.healthScore.components.map((c) => `${c.label} ${c.status}`).join(', ')}`,
        ].join('\n')
        return {
          content: [{ type: 'text', text }],
          structuredContent: { ...summary },
        }
      } catch (error) {
        return errorResult(error, userId, 'get_dashboard_summary')
      }
    },
  )
  server.registerTool(
    'list_payment_accounts',
    {
      _meta: oauthMetadata('list_payment_accounts'),
      title: 'List payment accounts',
      description:
        'List Cash & Bank and your credit cards. Match a card against its issuer and last four digits, and ask the user to resolve ambiguous matches. Use nextCursor to load another page.',
      inputSchema: listPaymentAccountsInput,
      annotations: { readOnlyHint: true },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (!userId || !handlerHasScope(ctx, 'list_payment_accounts')) {
        return toolError(
          'This call is not authorized to read payment accounts.',
        )
      }
      try {
        const { getMcpPaymentAccounts } = await import('./service')
        const page = await getMcpPaymentAccounts({ userId }, args, new Date())
        return {
          content: [
            {
              type: 'text',
              text: `Cash & Bank and ${page.cards.length} cards returned.`,
            },
          ],
          structuredContent: page,
        }
      } catch (error) {
        return errorResult(error, userId, 'list_payment_accounts')
      }
    },
  )
  server.registerTool(
    'update_transaction_payment',
    {
      _meta: oauthMetadata('update_transaction_payment'),
      title: 'Correct an expense payment method',
      description:
        'Assign Cash & Bank or an owned card to an existing expense, or correct its refund status. Use the transaction ID and updatedAt from get_transactions, and a card ID from list_payment_accounts. Ask the user to confirm the match before saving. Reuse the same requestId on retry.',
      inputSchema: updateTransactionPaymentInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (!userId || !handlerHasScope(ctx, 'update_transaction_payment')) {
        return toolError(
          'This call is not authorized to edit transaction payments.',
        )
      }
      const { env } = await import('../../../lib/env')
      if (!env.mcpWritesEnabled || !env.cardEntryEnabled) {
        return toolError('Payment method editing is currently disabled.')
      }
      try {
        const { updateMcpTransactionPayment } = await import('./service')
        const receipt = await updateMcpTransactionPayment(
          { userId },
          args,
          new Date(),
        )
        logger.info(
          `mcp update_transaction_payment completed for user ${userId}`,
        )
        return {
          content: [
            {
              type: 'text',
              text: `Payment method saved for transaction ${receipt.id}.`,
            },
          ],
          structuredContent: receipt,
        }
      } catch (error) {
        return errorResult(error, userId, 'update_transaction_payment')
      }
    },
  )
  server.registerTool(
    'update_transaction_payments_bulk',
    {
      _meta: oauthMetadata('update_transaction_payments_bulk'),
      title: 'Correct multiple expense payment methods',
      description:
        'Assign verified payment methods or correct card refund status on up to 25 existing expenses. Use ID and updatedAt from get_transactions. Submit only the matches the user confirmed. The whole batch rolls back on error. Reuse the same requestId on retry.',
      inputSchema: updateTransactionPaymentsBulkInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (
        !userId ||
        !handlerHasScope(ctx, 'update_transaction_payments_bulk')
      ) {
        return toolError(
          'This call is not authorized to edit transaction payments.',
        )
      }
      const { env } = await import('../../../lib/env')
      if (!env.mcpWritesEnabled || !env.cardEntryEnabled) {
        return toolError('Payment method editing is currently disabled.')
      }
      try {
        const { updateMcpTransactionPaymentsBulk } = await import('./service')
        const receipt = await updateMcpTransactionPaymentsBulk(
          { userId },
          args,
          new Date(),
        )
        logger.info(
          `mcp update_transaction_payments_bulk completed for user ${userId}`,
        )
        return {
          content: [
            {
              type: 'text',
              text: `Payment methods verified for ${receipt.updates.length} transactions.`,
            },
          ],
          structuredContent: receipt,
        }
      } catch (error) {
        return errorResult(error, userId, 'update_transaction_payments_bulk')
      }
    },
  )
  server.registerTool(
    'preview_transaction_payment_repair',
    {
      _meta: oauthMetadata('preview_transaction_payment_repair'),
      title: 'Preview a repayment conversion or undo',
      description:
        'Preview converting a confirmed, principal-only bill expense into a card repayment. Use the saved transaction ID and timestamp, the selected card ID and revision, and a new revisionId. To preview undo, use the original conversion details and revision ID. Show the review to the user before applying.',
      inputSchema: previewPaymentRepairInput,
      annotations: { readOnlyHint: true },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (
        !userId ||
        !handlerHasScope(ctx, 'preview_transaction_payment_repair')
      ) {
        return toolError(
          'This call is not authorized to review transaction payments.',
        )
      }
      try {
        const { previewMcpPaymentRepair } = await import('./service')
        const preview = await previewMcpPaymentRepair({ userId }, args)
        return {
          content: [
            {
              type: 'text',
              text: 'Review ready. The transaction is unchanged.',
            },
          ],
          structuredContent: preview,
        }
      } catch (error) {
        return errorResult(error, userId, 'preview_transaction_payment_repair')
      }
    },
  )
  server.registerTool(
    'apply_transaction_payment_repair',
    {
      _meta: oauthMetadata('apply_transaction_payment_repair'),
      title: 'Apply a reviewed repayment conversion or undo',
      description:
        'After the user confirms the preview, apply that exact conversion or undo. Copy the original arguments and reviewDigest from preview_transaction_payment_repair. Reuse the same requestId on retry.',
      inputSchema: applyPaymentRepairInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async (args, ctx) => {
      const userId = subjectOf(ctx)
      if (
        !userId ||
        !handlerHasScope(ctx, 'apply_transaction_payment_repair')
      ) {
        return toolError(
          'This call is not authorized to convert transaction payments.',
        )
      }
      const { env } = await import('../../../lib/env')
      if (!env.mcpWritesEnabled || !env.cardRepaymentWritesEnabled) {
        return toolError(
          'Historical repayment conversion is currently disabled.',
        )
      }
      try {
        const { applyMcpPaymentRepair } = await import('./service')
        const receipt = await applyMcpPaymentRepair(
          { userId },
          args,
          new Date(),
        )
        logger.info(
          `mcp apply_transaction_payment_repair completed for user ${userId}`,
        )
        return {
          content: [
            {
              type: 'text',
              text: `Reviewed payment change saved for transaction ${receipt.transactionId}.`,
            },
          ],
          structuredContent: receipt,
        }
      } catch (error) {
        return errorResult(error, userId, 'apply_transaction_payment_repair')
      }
    },
  )
  return server
}

/**
 * The web-standard fetch handler for POST /mcp. Built per request by the
 * route (the route owns the auth gate, the grant/rate gates and the
 * per-tool scope challenges; dynamic server-only imports stay here).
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
