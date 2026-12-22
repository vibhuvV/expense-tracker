/**
 * MCP service (docs/MCP_IMPLEMENTATION_PLAN.md steps 2–3): the business
 * rules behind the MCP tools. Framework-free (ADR-0013) — the tool glue
 * (server/tool.ts) is the only caller. Cross-feature reads and writes go
 * through the services (categories list, transactions create/list/spending),
 * never their repositories (Architecture §3).
 *
 * The write path is exactly-once per requestId: the (userId, requestId) key
 * is claimed inside the SAME transaction that writes the entry and its
 * revision; the sha-256 of the canonical VALIDATED arguments pins what was
 * asked, so a retry returns the ORIGINAL receipt (duplicated: true), reuse
 * with different arguments is a CONFLICT, and any failure rolls the claim
 * back — leaving the key free for a corrected retry. Replays are checked
 * BEFORE relative dates or category names are resolved, so a cross-midnight
 * retry returns the original receipt unchanged.
 */
import type { z } from 'zod'
import type { Scope } from '../../../db/owned'
import {
  addDays,
  isIsoDate,
  todayIn,
  DEFAULT_TIME_ZONE,
} from '../../../lib/dates'
import { AppError } from '../../../lib/errors'
import { formatMoney, parseAmount, sumMinor } from '../../../lib/money'
import { formatDay } from '../../../components/format'
import {
  DATE_FORMATS,
  DEFAULT_DATE_FORMAT,
  type DateFormat,
} from '../../auth/contracts'
import { listCategories } from '../../categories/server/service'
import type { CategoryDto } from '../../categories/schema'
import {
  createTransactionCore,
  getSpendingSummary,
  listTransactions,
  updateTransaction,
} from '../../transactions/server/service'
import { listPaymentCards } from '../../payment-cards/server/service'
import { paymentReview } from '../../transactions/payment-review'
import { repairPayments } from '../../transactions/server/repair'
import { dashboardMonth } from '../../insights/server/queries'
import { listForMonth } from '../../budgets/server/service'
import type { BudgetProgress } from '../../budgets/schema'
import { listGoals } from '../../goals/server/service'
import { healthScore } from '../../health-score/server/queries'
import {
  addTransactionInput,
  addTransactionsBulkInput,
  type AddTransactionInput,
  dashboardSummaryInput,
  dashboardSummaryDto,
  disconnectMcpInput,
  getTransactionsInput,
  mcpReceiptDto,
  mcpTransactionsPageDto,
  listPaymentAccountsInput,
  paymentAccountCardDto,
  updateTransactionPaymentInput,
  updateTransactionPaymentsBulkInput,
  mcpBulkPaymentUpdateReceipt,
  type paymentAssignmentInput,
  mcpPaymentUpdateReceipt,
  previewPaymentRepairInput,
  applyPaymentRepairInput,
  mcpPaymentRepairReceipt,
  type DashboardSummary,
  type DisconnectResult,
  type McpReceipt,
  type McpTransactionEntry,
  type McpTransactionsPage,
} from '../schema'
import { argsDigest } from './digest'
import * as repo from './repo'
import type { McpClaimRow, McpTransactionWrite } from './repo'
import { parseMcpInput } from './validation'

/* --------------------------------------------------------------------- *
 * Shared plumbing
 * --------------------------------------------------------------------- */

/** The user's display preferences, with the column defaults as the fallback. */
interface UserPrefs {
  timeZone: string
  dateFormat: DateFormat
}

async function loadPrefs(
  scope: Scope,
  tx?: McpTransactionWrite,
): Promise<UserPrefs> {
  const row = await repo.findUserDisplayPrefs(scope, tx)
  const dateFormat = DATE_FORMATS.find((format) => format === row?.dateFormat)
  return {
    timeZone: row?.timeZone ?? DEFAULT_TIME_ZONE,
    dateFormat: dateFormat ?? DEFAULT_DATE_FORMAT,
  }
}

/**
 * The active-exact category matching rule (plan step 3): trimmed,
 * case-insensitive match among the caller's ACTIVE categories of the given
 * kind (kind absent = all kinds, for the read tools). Zero matches asks for
 * an exact active category; several matches are ambiguous and ask too (the
 * write path can never hit that — same-kind names are unique per user — but
 * the read filter with kind omitted can, e.g. an expense AND an income
 * category both named Coffee).
 */
async function matchActiveCategory(
  scope: Scope,
  name: string,
  kind: 'expense' | 'income' | undefined,
  tx?: McpTransactionWrite,
): Promise<CategoryDto> {
  const rows = await listCategories(scope, { kind, includeArchived: false }, tx)
  const needle = name.toLowerCase()
  const matches = rows.filter((row) => row.name.toLowerCase() === needle)
  if (matches.length === 0) {
    throw new AppError(
      'VALIDATION',
      kind === undefined
        ? `No active category named “${name}”. Use the exact name of one of your active categories.`
        : `No active ${kind} category named “${name}”. Use the exact name of one of your active ${kind} categories.`,
      { fieldErrors: { category: 'No matching active category.' } },
    )
  }
  if (matches.length > 1) {
    throw new AppError(
      'VALIDATION',
      `“${name}” matches ${matches.length} active categories (expense and income). Say which kind, or use a unique category name.`,
      { fieldErrors: { category: 'Ambiguous category name.' } },
    )
  }
  return matches[0] as CategoryDto
}

/** 'today' / 'yesterday' resolve in the user's zone; ISO days pass through. */
function resolveDay(word: string, timeZone: string, now: Date): string {
  if (word === 'today') return todayIn(timeZone, now)
  if (word === 'yesterday') return addDays(todayIn(timeZone, now), -1)
  if (!isIsoDate(word)) {
    throw new AppError('VALIDATION', 'Use a real date in YYYY-MM-DD format.')
  }
  return word
}

/** The committed receipt of an earlier call — flagged as a replay. */
function replayOf(claim: McpClaimRow, digest: string): McpReceipt {
  if (claim.argsDigest !== digest) {
    throw new AppError(
      'CONFLICT',
      'This request ID was already used with different arguments. Send a fresh request ID for a new entry.',
    )
  }
  // Pre-rollout receipts had no classification. Replay the original reporting
  // semantics even if the user has since reviewed that transaction.
  const parsed = mcpReceiptDto
    .partial({ reportingClassification: true })
    .safeParse(claim.result)
  if (!parsed.success) {
    // Unreachable: a claim is only committed together with its receipt.
    throw new AppError(
      'CONFLICT',
      'The original result for this request ID is unavailable. Send a fresh request ID.',
    )
  }
  return {
    ...parsed.data,
    reportingClassification:
      parsed.data.reportingClassification ??
      (parsed.data.kind === 'income' ? 'income' : 'spending'),
    duplicated: true,
  }
}

/* --------------------------------------------------------------------- *
 * add_transaction — write, idempotent
 * --------------------------------------------------------------------- */

/**
 * Resolves the entry and saves it exactly once per `requestId`.
 *
 * @param scope - The caller's scope, built server-side from the verified
 *   access token's subject — never from tool input.
 * @param input - The tool arguments (AddTransactionInput); re-validated
 *   here (strictObject). `amount` stays the raw string and is parsed once,
 *   downstream, by the transactions feature (ADR-0005).
 * @param now - Injected clock (tests time-travel; relative days follow it).
 */
export async function saveMcpTransaction(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<McpReceipt> {
  // (a) Strict validation — the wire schema is the boundary; the digest is
  // taken over the canonical VALIDATED arguments, never the raw payload.
  const args = parseMcpInput(addTransactionInput, input)
  const digest = argsDigest(args)

  // (b) Replay check BEFORE resolving relative dates or categories: a retry
  // must return the ORIGINAL receipt even across midnight, and a changed
  // payload must conflict without touching any account data.
  const existing = await repo.findClaim(scope, args.requestId)
  if (existing) return replayOf(existing, digest)

  return repo.inMcpTransaction(scope, (tx) =>
    saveClaimedTransaction(scope, args, digest, now, tx),
  )
}

/** Saves a batch atomically, with the same per-entry keys as the single tool. */
export async function saveMcpTransactionsBulk(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<McpReceipt[]> {
  const { transactions } = parseMcpInput(addTransactionsBulkInput, input)
  return repo.inMcpTransaction(scope, async (tx) => {
    const receipts: McpReceipt[] = []
    for (const [index, args] of transactions.entries()) {
      try {
        receipts.push(
          await saveClaimedTransaction(scope, args, argsDigest(args), now, tx),
        )
      } catch (error) {
        if (error instanceof AppError) {
          throw new AppError(
            error.code,
            `Transaction ${index + 1}: ${error.message} No new transactions were saved.`,
          )
        }
        throw error
      }
    }
    return receipts
  })
}

async function saveClaimedTransaction(
  scope: Scope,
  args: AddTransactionInput,
  digest: string,
  now: Date,
  tx: McpTransactionWrite,
): Promise<McpReceipt> {
  const claimed = await repo.insertClaim(
    scope,
    { requestId: args.requestId, argsDigest: digest },
    tx,
  )
  if (!claimed) {
    // Another call won the key. It has committed (the unique index released
    // us), so its claim AND receipt are visible here in read committed.
    const committed = await repo.findClaim(scope, args.requestId, tx)
    if (!committed) {
      // Unreachable behind the advisory lock; refusing keeps a race from
      // ever double-writing.
      throw new AppError(
        'CONFLICT',
        'Another request with this ID is still in progress. Retry the same request ID shortly.',
      )
    }
    return replayOf(committed, digest)
  }

  const prefs = await loadPrefs(scope, tx)
  const day = resolveDay(args.date, prefs.timeZone, now)
  const category = await matchActiveCategory(
    scope,
    args.category,
    args.kind,
    tx,
  )
  const dto = await createTransactionCore(
    scope,
    {
      kind: args.kind,
      // One authoritative parse of the raw string (ADR-0005): the shared
      // write core takes integer paise. The wire schema already
      // shape-checked the string; parseAmount owns the range/zero rules
      // and any rejection throws here — rolling the claim back.
      amountMinor: parseAmount(args.amount),
      currency: 'INR',
      date: day,
      categoryId: category.id,
      notes: args.notes ?? null,
      tags: args.tags ?? [],
    },
    now,
    tx,
  )
  const receipt: McpReceipt = {
    savedId: dto.id,
    reportingClassification: dto.reportingClassification,
    kind: args.kind,
    amountMinor: dto.amountMinor,
    amountDisplay: formatMoney(dto.amountMinor, dto.currency),
    currency: 'INR',
    categoryId: category.id,
    category: category.name,
    date: dto.date,
    dateDisplay: formatDay(dto.date, prefs.dateFormat),
    duplicated: false,
  }
  await repo.storeClaimResult(scope, args.requestId, receipt, now, tx)
  return receipt
}

export async function getMcpPaymentAccounts(
  scope: Scope,
  input: unknown,
  now: Date,
) {
  const filters = parseMcpInput(listPaymentAccountsInput, input)
  const page = await listPaymentCards(scope, filters, now)
  return {
    cashBank: { name: 'Cash & Bank', paymentMethod: 'cash_bank' as const },
    asOf: page.asOf,
    cards: page.items.map(
      ({
        id,
        name,
        issuer,
        lastFour,
        currency,
        revision,
        archivedAt,
        outstandingMinor,
      }) =>
        paymentAccountCardDto.parse({
          id,
          name,
          issuer,
          lastFour,
          currency,
          revision,
          archivedAt,
          outstandingMinor,
        }),
    ),
    nextCursor: page.nextCursor,
  }
}

async function savePaymentChange<T extends { duplicated: boolean }>(
  scope: Scope,
  operation: string,
  args: { requestId: string },
  receiptSchema: z.ZodType<T>,
  now: Date,
  save: (tx: McpTransactionWrite) => Promise<T>,
): Promise<T> {
  // Keep legacy add-transaction digests intact and distinguish payment actions
  // even when they share the same request ID space.
  const digest = argsDigest({ operation, args })
  return repo.inMcpTransaction(scope, async (tx) => {
    const claimed = await repo.insertClaim(
      scope,
      { requestId: args.requestId, argsDigest: digest },
      tx,
    )
    if (!claimed) {
      const committed = await repo.findClaim(scope, args.requestId, tx)
      if (committed?.argsDigest !== digest) {
        throw new AppError(
          'CONFLICT',
          'This request ID was already used. Use a new ID for a different change.',
        )
      }
      const original = parseMcpInput(receiptSchema, committed.result)
      return { ...original, duplicated: true }
    }
    const receipt = await save(tx)
    await repo.storeClaimResult(scope, args.requestId, receipt, now, tx)
    return receipt
  })
}

async function applyPaymentAssignment(
  scope: Scope,
  args: z.infer<typeof paymentAssignmentInput>,
  now: Date,
  tx: McpTransactionWrite,
) {
  const dto = await updateTransaction(
    scope,
    {
      id: args.transactionId,
      paymentMethod: args.paymentMethod,
      cardId: args.cardId ?? null,
      isRefund: args.isRefund,
    },
    now,
    { tx, expectedUpdatedAt: args.expectedUpdatedAt, kind: 'expense' },
  )
  return {
    id: dto.id,
    paymentMethod: dto.paymentMethod,
    cardId: dto.cardId,
    isRefund: dto.isRefund,
    updatedAt: dto.updatedAt,
  }
}

export async function updateMcpTransactionPayment(
  scope: Scope,
  input: unknown,
  now: Date,
) {
  const args = parseMcpInput(updateTransactionPaymentInput, input)
  return savePaymentChange(
    scope,
    'update_transaction_payment',
    args,
    mcpPaymentUpdateReceipt,
    now,
    async (tx) =>
      mcpPaymentUpdateReceipt.parse({
        ...(await applyPaymentAssignment(scope, args, now, tx)),
        duplicated: false,
      }),
  )
}

export async function updateMcpTransactionPaymentsBulk(
  scope: Scope,
  input: unknown,
  now: Date,
) {
  const args = parseMcpInput(updateTransactionPaymentsBulkInput, input)
  return savePaymentChange(
    scope,
    'update_transaction_payments_bulk',
    args,
    mcpBulkPaymentUpdateReceipt,
    now,
    async (tx) => {
      const updates = []
      for (const [index, assignment] of args.updates.entries()) {
        try {
          updates.push(await applyPaymentAssignment(scope, assignment, now, tx))
        } catch (error) {
          if (!(error instanceof AppError)) throw error
          throw new AppError(
            error.code,
            `Payment change ${index + 1}: ${error.message} The batch was rolled back.`,
          )
        }
      }
      return mcpBulkPaymentUpdateReceipt.parse({ updates, duplicated: false })
    },
  )
}

export async function previewMcpPaymentRepair(scope: Scope, input: unknown) {
  const { action, ...item } = parseMcpInput(previewPaymentRepairInput, input)
  const rows = await repairPayments(scope, [item], 'preview')
  const review = paymentReview(rows, action)
  return { review, reviewDigest: argsDigest({ item, review }) }
}

export async function applyMcpPaymentRepair(
  scope: Scope,
  input: unknown,
  now: Date,
) {
  const args = parseMcpInput(applyPaymentRepairInput, input)
  const {
    action,
    requestId: _requestId,
    confirmed: _confirmed,
    reviewDigest,
    ...item
  } = args
  return savePaymentChange(
    scope,
    'apply_transaction_payment_repair',
    args,
    mcpPaymentRepairReceipt,
    now,
    async (tx) => {
      // Hold the selection locks through both the review check and the write.
      const rows = await repairPayments(scope, [item], 'preview', tx)
      const review = paymentReview(rows, action)
      if (argsDigest({ item, review }) !== reviewDigest) {
        throw new AppError(
          'CONFLICT',
          'The review changed. Generate a fresh preview.',
        )
      }
      await repairPayments(scope, [item], action, tx)
      return {
        transactionId: item.transactionId,
        cardId: item.cardId,
        revisionId: item.revisionId,
        action,
        duplicated: false,
      }
    },
  )
}

/**
 * Display name per OAuth client id (unknown ids map to null — shown as
 * claims). The functions file reaches data only through this service
 * (Architecture §3): the underlying read lives in the repo.
 */
export function findClientNames(
  clientIds: string[],
): Promise<Map<string, string | null>> {
  return repo.findClientNames(clientIds)
}

/**
 * The clientIds among the list that are actually linked to the MCP
 * resource — the status panel's "already filtered to MCP clients"
 * contract (a plain OAuth consent for some other client must never
 * surface as an Expense Tracker integration).
 */
export function mcpLinkedClientIds(
  clientIds: string[],
  mcpResource: string,
): Promise<Set<string>> {
  return repo.findMcpLinkedClientIds(clientIds, mcpResource)
}

/**
 * Disconnect (plan step 2): revokes the grant AND the tokens. The consent
 * row is loaded through a SCOPED query first — a foreign or unknown
 * consentId is a 404 and nothing is touched — and the clientId that names
 * the token families to delete comes from that verified row, never from
 * client input. One transaction: refresh tokens (offline_access could mint
 * new access tokens indefinitely), access tokens, then the consent row.
 */
export async function disconnectMcpClient(
  scope: Scope,
  input: unknown,
): Promise<DisconnectResult> {
  const { consentId } = parseMcpInput(disconnectMcpInput, input)
  const consent = await repo.findOwnedConsent(scope, consentId)
  if (!consent) {
    throw new AppError('NOT_FOUND', 'No such linked client on this account.')
  }
  return repo.inMcpTransaction(scope, async (tx) => {
    const tokens = await repo.deleteClientTokens(scope, consent.clientId, tx)
    // The consent row is the /mcp gate's source of truth — delete it last,
    // inside the same transaction, so the gate and the token store agree.
    if (!(await repo.deleteOwnedConsent(scope, consentId, tx))) {
      throw new AppError('NOT_FOUND', 'No such linked client on this account.')
    }
    return {
      clientId: consent.clientId,
      revokedRefreshTokens: tokens.refresh,
      revokedAccessTokens: tokens.access,
    }
  })
}

/* --------------------------------------------------------------------- *
 * get_transactions — read
 * --------------------------------------------------------------------- */

/**
 * The receipt-style list: resolves an optional category NAME with the same
 * active-exact rule, then runs the TRANSACTIONS LIST service — filters,
 * parsing and cursor semantics are the Transactions page's own, so reads
 * can never drift from it (plan step 3, amended). Reads are safe to repeat;
 * no idempotency layer.
 */
export async function getMcpTransactions(
  scope: Scope,
  input: unknown,
  includeCardIds = false,
): Promise<McpTransactionsPage> {
  const args = parseMcpInput(getTransactionsInput, input)
  if (args.kind === 'transfer' && args.category !== undefined) {
    throw new AppError('VALIDATION', 'Card repayments do not have a category.')
  }
  const prefs = await loadPrefs(scope)
  const category =
    args.category !== undefined
      ? await matchActiveCategory(
          scope,
          args.category,
          args.kind === 'transfer' ? undefined : args.kind,
        )
      : undefined

  const page = await listTransactions(
    scope,
    {
      kind: args.kind,
      reportingClassification: args.reportingClassification,
      paymentMethod: args.paymentMethod,
      from: args.from,
      to: args.to,
      categoryId: category?.id,
      q: args.q,
      amountMin: args.amountMin,
      amountMax: args.amountMax,
      cursor: args.cursor,
      pageSize: args.limit,
    },
    { searchCardNames: false },
  )

  const items: McpTransactionEntry[] = page.items.map((dto) => ({
    id: dto.id,
    date: dto.date,
    dateDisplay: formatDay(dto.date, prefs.dateFormat),
    kind: dto.kind,
    reportingClassification: dto.reportingClassification,
    paymentMethod: dto.paymentMethod,
    updatedAt: dto.updatedAt,
    ...(includeCardIds ? { cardId: dto.cardId } : {}),
    isRefund: dto.isRefund,
    amountMinor: dto.amountMinor,
    // FIN-01: refunds reconcile against consumption with a negative sign
    // (Architecture §8); the stored amount stays positive.
    signedAmountMinor: dto.isRefund
      ? sumMinor(0, -dto.amountMinor)
      : dto.amountMinor,
    amountDisplay: formatMoney(dto.amountMinor, dto.currency),
    currency: dto.currency,
    category: dto.category?.name ?? null,
    tags: dto.tags,
    notes: dto.notes,
  }))
  // The output contract is validated at the boundary (safe integers,
  // enums) — the same guarantee getMcpDashboardSummary gives its summary —
  // so an upstream read-model drift surfaces as a VALIDATION, not as
  // silently malformed tool output.
  return parseMcpInput(mcpTransactionsPageDto, {
    items,
    nextCursor: page.nextCursor,
  })
}

/* --------------------------------------------------------------------- *
 * get_dashboard_summary — read
 * --------------------------------------------------------------------- */

/** One per-currency total with its formatted display. */
function moneyRow(total: { currency: string; amountMinor: number }): {
  currency: string
  amountMinor: number
  amountDisplay: string
} {
  return {
    currency: total.currency,
    amountMinor: total.amountMinor,
    amountDisplay: formatMoney(total.amountMinor, total.currency),
  }
}

/**
 * The period-aware text line for one budget row (BUD-01 task 4.6): the
 * budgets feature's server-composed reason stays the wording (Architecture
 * §3 — never recomposed here); the line appends, per period, only the facts
 * this row carries that the reason leaves out — what carries forward for a
 * rollover month, months elapsed and the about-X-a-month funding for an
 * annual one. For `monthly` the text is EXACTLY the reason, so the
 * connector's monthly wording never changed (D7: `budgetMinor`/`reason`
 * already compare spend with the right number).
 */
function budgetText(budget: BudgetProgress): string {
  if (budget.periodKind === 'rollover') {
    const carryOut = budget.carriesOutMinor ?? null
    // Over and at-limit reasons already end with "nothing carries to next
    // month", and those months carry out zero — only a remainder adds words.
    return carryOut !== null && carryOut > 0
      ? `${budget.reason} ${formatMoney(carryOut, budget.currency)} carries to next month.`
      : budget.reason
  }
  if (budget.periodKind === 'annual') {
    const months = budget.annualMonthsElapsed
    const funding = budget.monthlyFundingMinor
    // typeof narrows the nullable-optional seam fields to a plain number.
    return typeof months === 'number' && typeof funding === 'number'
      ? `${budget.reason} ${months} of 12 months elapsed, about ${formatMoney(funding, budget.currency)} a month.`
      : budget.reason
  }
  return budget.reason
}

/**
 * The dashboard's aggregates for one month (default: the current month in
 * the user's timezone), assembled from the SAME read seams the dashboard
 * route renders — insights KPIs/deltas model, budgets' typed progress seam,
 * the goals list with live progress and the health score (which always
 * scores the CURRENT month, exactly like the dashboard card). Compact and
 * labelled: the output doubles as the dashboard's text alternative.
 */
export async function getMcpDashboardSummary(
  scope: Scope,
  input: unknown,
  now: Date,
): Promise<DashboardSummary> {
  const args = parseMcpInput(dashboardSummaryInput, input)
  const prefs = await loadPrefs(scope)
  const today = todayIn(prefs.timeZone, now)
  const month = args.month ?? today.slice(0, 7)

  const [spending, dashboard, budgetMonth, goals, health] = await Promise.all([
    getSpendingSummary(scope, today),
    dashboardMonth(scope, { month, today }),
    // The whole month view: its budgets carry the status reason and the
    // coverage figure (FIN-02), not just the per-category progress.
    listForMonth(scope, { month }),
    listGoals(scope, today),
    healthScore(scope, { today, now }),
  ])

  const summary: DashboardSummary = {
    month,
    today,
    timeZone: prefs.timeZone,
    spending: {
      today: moneyRow({
        currency: spending.currency,
        amountMinor: spending.today,
      }),
      lastSevenDays: moneyRow({
        currency: spending.currency,
        amountMinor: spending.lastSevenDays,
      }),
    },
    income: dashboard.kpis.income.map(moneyRow),
    expenses: dashboard.kpis.expenses.map(moneyRow),
    investmentReporting: dashboard.investmentReporting ?? false,
    investments: dashboard.investments.map(moneyRow),
    // FIN-01: present only after opt-in; an empty array before it, never a
    // zero — the figure does not exist while contributions sit in expenses.
    incomeAfterSpendingAndInvestments: (
      dashboard.afterSpendingAndInvestments ?? []
    ).map(moneyRow),
    savingsRate: dashboard.kpis.savingsRate,
    net: dashboard.kpis.savings.map(moneyRow),
    cashFlow: dashboard.cashFlow.map((total) => ({
      ...moneyRow(total),
      complete: total.unknownExpenseCount === 0,
      unknownExpenseCount: total.unknownExpenseCount,
    })),
    budgets: budgetMonth.budgets.map((budget) => ({
      category: budget.categoryName,
      status: budget.status,
      currency: budget.currency,
      budgetMinor: budget.budgetMinor,
      budgetDisplay: formatMoney(budget.budgetMinor, budget.currency),
      spentMinor: budget.spentMinor,
      spentDisplay: formatMoney(budget.spentMinor, budget.currency),
      remainingMinor: budget.remainingMinor,
      remainingDisplay: formatMoney(budget.remainingMinor, budget.currency),
      // FIN-02: the same final text the budgets page shows, and the fixed
      // flag that turns "at limit" into "paid in full".
      reason: budget.reason,
      categoryIsFixed: budget.categoryIsFixed,
      // BUD-01 (D7): the allowance's parts on the wire, additive — a reader
      // that ignores them still compares spent with budgetMinor. assemble.ts
      // always puts the period fields on the seam's wire; the fallbacks are
      // its documented monthly constants for a row without a period fold.
      periodKind: budget.periodKind ?? 'monthly',
      baseMinor: budget.baseMinor ?? budget.budgetMinor,
      baseDisplay: formatMoney(
        budget.baseMinor ?? budget.budgetMinor,
        budget.currency,
      ),
      carryInMinor: budget.carryInMinor ?? 0,
      carryInDisplay: formatMoney(budget.carryInMinor ?? 0, budget.currency),
      carryOutMinor: budget.carriesOutMinor ?? null,
      carryOutDisplay:
        budget.carriesOutMinor === null || budget.carriesOutMinor === undefined
          ? null
          : formatMoney(budget.carriesOutMinor, budget.currency),
      annualMonthsElapsed: budget.annualMonthsElapsed ?? null,
      monthlyFundingMinor: budget.monthlyFundingMinor ?? null,
      monthlyFundingDisplay:
        budget.monthlyFundingMinor === null ||
        budget.monthlyFundingMinor === undefined
          ? null
          : formatMoney(budget.monthlyFundingMinor, budget.currency),
      text: budgetText(budget),
    })),
    budgetCoverage: budgetMonth.coverage,
    goals: goals.map((goal) => ({
      name: goal.name,
      status: goal.status,
      currency: goal.currency,
      targetMinor: goal.targetMinor,
      targetDisplay: formatMoney(goal.targetMinor, goal.currency),
      savedMinor: goal.savedMinor,
      savedDisplay: formatMoney(goal.savedMinor, goal.currency),
      progressPercent: goal.progressPercent,
    })),
    healthScore: {
      total: health.total,
      components: health.components.map((component) => ({
        id: component.id,
        label: component.label,
        status: component.status,
        points: component.points,
        maxPoints: component.maxPoints,
      })),
    },
  }
  // The output contract is validated at the boundary (safe integers, enums)
  // so a drift in an upstream read model surfaces as a VALIDATION, not as
  // silent malformed tool output.
  return parseMcpInput(dashboardSummaryDto, summary)
}
