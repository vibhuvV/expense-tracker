/**
 * MCP tool contract (docs/MCP_IMPLEMENTATION_PLAN.md step 1): the
 * `add_transaction` Zod schema is the wire boundary for ChatGPT tool calls.
 * Pure validation — no framework, no server imports.
 *
 * The rules under test mirror the plan table: strict input (no unknown
 * fields, never a user id), raw INR amount strings only (the transactions
 * feature owns parseAmount), date as an ISO day or today/yesterday
 * (defaulting to today), limits identical to the app's own entry form, and
 * a UUID requestId per intended entry.
 */
import { describe, expect, test } from 'vitest'

import {
  addTransactionInput,
  addTransactionsBulkInput,
  dashboardSummaryInput,
  dashboardSummaryDto,
  getTransactionsInput,
  mcpReceiptDto,
  mcpTransactionEntryDto,
} from '../../../src/features/mcp/schema'
import {
  budgetCoverageDto,
  budgetStatusSchema,
} from '../../../src/features/budgets/schema'
import { healthBudgetStatusDto } from '../../../src/features/health-score/schema'
import { isIsoDate } from '../../../src/lib/dates'

/** A minimal valid call — one field varied per case. */
const VALID = {
  kind: 'expense',
  amount: '450.50',
  category: 'Groceries',
  requestId: '7e6c3c58-b0d5-4d0f-9f3e-2b6f9b1c5a01',
} as const

describe('addTransactionsBulkInput', () => {
  const entries = Array.from({ length: 26 }, () => ({
    ...VALID,
    requestId: crypto.randomUUID(),
  }))

  test('accepts 25 entries and applies the single-entry defaults', () => {
    const result = addTransactionsBulkInput.parse({
      transactions: entries.slice(0, 25),
    })
    expect(result.transactions).toHaveLength(25)
    expect(result.transactions[0]?.date).toBe('today')
  })

  test.each([
    { transactions: [] },
    { transactions: entries },
    {
      transactions: [
        VALID,
        { ...VALID, requestId: VALID.requestId.toUpperCase() },
      ],
    },
    { transactions: [{ ...VALID, userId: 'other-user' }] },
    { transactions: [VALID], userId: 'other-user' },
  ])('rejects invalid batch input %#', (input) => {
    expect(addTransactionsBulkInput.safeParse(input).success).toBe(false)
  })
})

/** Parses and hands back the first issue message (must exist — else throw). */
function issueOf(input: unknown): string {
  const result = addTransactionInput.safeParse(input)
  if (result.success) {
    throw new Error(`expected ${JSON.stringify(input)} to be rejected`)
  }
  return result.error.issues[0]?.message ?? ''
}

describe('addTransactionInput — the happy path', () => {
  test('a minimal valid call defaults date to today', () => {
    const parsed = addTransactionInput.parse({ ...VALID })
    expect(parsed.date).toBe('today')
    expect(parsed.kind).toBe('expense')
    expect(parsed.amount).toBe('450.50')
    expect(parsed.category).toBe('Groceries')
  })

  test('yesterday is accepted literally', () => {
    const parsed = addTransactionInput.parse({ ...VALID, date: 'yesterday' })
    expect(parsed.date).toBe('yesterday')
  })

  test('an explicit ISO calendar day is accepted as-is', () => {
    const parsed = addTransactionInput.parse({ ...VALID, date: '2026-12-15' })
    expect(parsed.date).toBe('2026-12-15')
  })

  test('a look-alike but impossible day is rejected', () => {
    expect(() =>
      addTransactionInput.parse({ ...VALID, date: '2026-02-30' }),
    ).toThrow()
    expect(() =>
      addTransactionInput.parse({ ...VALID, date: '15/12/2026' }),
    ).toThrow()
  })

  test('income is a valid kind', () => {
    const parsed = addTransactionInput.parse({ ...VALID, kind: 'income' })
    expect(parsed.kind).toBe('income')
  })

  test('whole rupees may omit the paise fraction', () => {
    const parsed = addTransactionInput.parse({ ...VALID, amount: '450' })
    expect(parsed.amount).toBe('450')
  })

  test('notes and tags ride along and default sensibly', () => {
    const parsed = addTransactionInput.parse({
      ...VALID,
      notes: 'Team lunch',
      tags: ['work', 'lunch'],
    })
    expect(parsed.notes).toBe('Team lunch')
    expect(parsed.tags).toEqual(['work', 'lunch'])
    const bare = addTransactionInput.parse({ ...VALID })
    expect(bare.notes).toBeUndefined()
    expect(bare.tags).toBeUndefined()
  })
})

describe('addTransactionInput — strictness', () => {
  test('an unknown field is rejected', () => {
    expect(() =>
      addTransactionInput.parse({ ...VALID, promoCode: 'FREE' }),
    ).toThrow()
  })

  test('a user-id-ish field is rejected — the caller never names a user', () => {
    expect(() =>
      addTransactionInput.parse({
        ...VALID,
        userId: 'someone-elses-id',
      }),
    ).toThrow()
    expect(() =>
      addTransactionInput.parse({
        ...VALID,
        user_id: 'someone-elses-id',
      }),
    ).toThrow()
  })
})

describe('addTransactionInput — amount strings', () => {
  test.each(['0', '0.00', '0.0'])('%s (zero) is rejected', (amount) => {
    expect(issueOf({ ...VALID, amount })).toBeTruthy()
  })

  test.each(['-5', '-0.50'])('%s (negative) is rejected', (amount) => {
    expect(issueOf({ ...VALID, amount })).toBeTruthy()
  })

  test.each(['1.234', '1,250.50', '₹450'])(
    '%s (bad format) is rejected',
    (amount) => {
      expect(issueOf({ ...VALID, amount })).toBeTruthy()
    },
  )

  test.each(['abc', '', '   '])('%s (not a number) is rejected', (amount) => {
    expect(issueOf({ ...VALID, amount })).toBeTruthy()
  })

  test('an absurdly long string is rejected before it reaches the service', () => {
    expect(issueOf({ ...VALID, amount: '1'.repeat(16) })).toBeTruthy()
  })
})

describe('addTransactionInput — requestId', () => {
  test('a non-UUID requestId is rejected', () => {
    expect(() =>
      addTransactionInput.parse({ ...VALID, requestId: 'retry-1' }),
    ).toThrow()
    expect(() =>
      addTransactionInput.parse({ ...VALID, requestId: '' }),
    ).toThrow()
    expect(() =>
      addTransactionInput.parse({ ...VALID, requestId: 42 }),
    ).toThrow()
  })

  test('any real UUID shape passes through unchanged', () => {
    const id = crypto.randomUUID()
    const parsed = addTransactionInput.parse({
      ...VALID,
      requestId: id,
    })
    expect(parsed.requestId).toBe(id)
  })
})

describe('addTransactionInput — limits', () => {
  test('notes longer than 500 characters are rejected', () => {
    expect(() =>
      addTransactionInput.parse({ ...VALID, notes: 'x'.repeat(501) }),
    ).toThrow()
    expect(() =>
      addTransactionInput.parse({ ...VALID, notes: 'x'.repeat(500) }),
    ).not.toThrow()
  })

  test('more than 10 tags are rejected', () => {
    const tags = Array.from({ length: 11 }, (_, i) => `tag-${i}`)
    expect(() => addTransactionInput.parse({ ...VALID, tags })).toThrow()
  })

  test('a tag over 30 characters is rejected', () => {
    expect(() =>
      addTransactionInput.parse({ ...VALID, tags: ['x'.repeat(31)] }),
    ).toThrow()
  })

  test('an empty tag is rejected', () => {
    expect(() =>
      addTransactionInput.parse({ ...VALID, tags: ['  '] }),
    ).toThrow()
  })

  test('a category name over 80 characters is rejected', () => {
    expect(() =>
      addTransactionInput.parse({ ...VALID, category: 'x'.repeat(81) }),
    ).toThrow()
  })

  test('a missing required field is rejected', () => {
    const { kind: _kind, ...noKind } = VALID
    expect(() => addTransactionInput.parse(noKind)).toThrow()
    const { amount: _amount, ...noAmount } = VALID
    expect(() => addTransactionInput.parse(noAmount)).toThrow()
    const { category: _category, ...noCategory } = VALID
    expect(() => addTransactionInput.parse(noCategory)).toThrow()
    const { requestId: _requestId, ...noRequestId } = VALID
    expect(() => addTransactionInput.parse(noRequestId)).toThrow()
  })
})

describe('mcpReceiptDto', () => {
  test('accepts the receipt the service promises (duplicated flag present)', () => {
    const receipt = {
      savedId: crypto.randomUUID(),
      reportingClassification: 'spending',
      kind: 'expense',
      amountMinor: 45050,
      amountDisplay: '₹450.50',
      currency: 'INR',
      categoryId: crypto.randomUUID(),
      category: 'Groceries',
      date: '2026-12-15',
      dateDisplay: '15 Dec 2026',
      duplicated: false,
    }
    const parsed = mcpReceiptDto.parse(receipt)
    expect(parsed.duplicated).toBe(false)
    expect(isIsoDate(parsed.date)).toBe(true)
  })

  test('rejects a float amountMinor and a missing duplicated flag', () => {
    const base = {
      savedId: crypto.randomUUID(),
      reportingClassification: 'spending',
      kind: 'expense',
      amountDisplay: '₹450.50',
      currency: 'INR',
      categoryId: crypto.randomUUID(),
      category: 'Groceries',
      date: '2026-12-15',
      dateDisplay: '15 Dec 2026',
      duplicated: false,
    }
    expect(() => mcpReceiptDto.parse({ ...base, amountMinor: 450.5 })).toThrow()
    const { duplicated: _duplicated, ...withoutFlag } = base
    expect(() => mcpReceiptDto.parse(withoutFlag)).toThrow()
  })
})

describe('mcpTransactionEntryDto — signedAmountMinor (FIN-01)', () => {
  const base = {
    id: crypto.randomUUID(),
    date: '2026-12-15',
    dateDisplay: '15 Dec 2026',
    kind: 'expense',
    reportingClassification: 'spending',
    paymentMethod: 'card',
    updatedAt: '2026-12-15T10:30:00.000Z',
    amountMinor: 20000,
    amountDisplay: '₹200.00',
    currency: 'INR',
    category: 'Groceries',
    tags: [],
    notes: null,
  }

  test('a refund row carries a negative signed amount next to the positive stored one', () => {
    const refund = mcpTransactionEntryDto.parse({
      ...base,
      isRefund: true,
      signedAmountMinor: -20000,
    })
    expect(refund.signedAmountMinor).toBe(-20000)
    expect(refund.amountMinor).toBe(20000)
    expect(refund.isRefund).toBe(true)
  })

  test('an ordinary row stores the amount and its signed copy equal', () => {
    const entry = mcpTransactionEntryDto.parse({
      ...base,
      signedAmountMinor: 20000,
    })
    expect(entry.signedAmountMinor).toBe(entry.amountMinor)
    expect(entry.isRefund).toBeUndefined()
  })

  test('the signed amount is required and must be a safe integer', () => {
    expect(() => mcpTransactionEntryDto.parse({ ...base })).toThrow()
    expect(() =>
      mcpTransactionEntryDto.parse({ ...base, signedAmountMinor: 1.5 }),
    ).toThrow()
  })
})

describe('dashboardSummaryDto — incomeAfterSpendingAndInvestments (FIN-01)', () => {
  test('the residual array is required, so off state means empty, never missing', () => {
    const shape = dashboardSummaryDto.shape
    expect(shape.incomeAfterSpendingAndInvestments).toBeDefined()
    // No `.optional()` — callers always get an array (empty before opt-in).
    expect(() =>
      shape.incomeAfterSpendingAndInvestments.parse(undefined),
    ).toThrow()
    expect(shape.incomeAfterSpendingAndInvestments.parse([])).toEqual([])
  })
})

describe('dashboardSummaryDto — budgets (FIN-02)', () => {
  const budgetRow = dashboardSummaryDto.shape.budgets.element
  /** Pocket Money, ₹10,000 of ₹10,000 — the roadmap's at-limit row. */
  const atLimit = {
    category: 'Pocket Money',
    status: 'at_limit',
    currency: 'INR',
    budgetMinor: 10_00_000,
    budgetDisplay: '₹10,000.00',
    spentMinor: 10_00_000,
    spentDisplay: '₹10,000.00',
    remainingMinor: 0,
    remainingDisplay: '₹0.00',
    reason: 'Fully used — ₹10,000.00 of ₹10,000.00. Anything more is over.',
    categoryIsFixed: false,
  }

  test('a budget spent exactly to its limit is at_limit on the wire, not over', () => {
    expect(budgetRow.parse(atLimit)).toEqual(atLimit)
    expect(budgetStatusSchema.options).toEqual([
      'ok',
      'warning',
      'at_limit',
      'over',
    ])
  })

  test('the status enum is the budgets contract — one list, reused by the health score', () => {
    expect(budgetRow.shape.status).toBe(budgetStatusSchema)
    expect(healthBudgetStatusDto.shape.status).toBe(budgetStatusSchema)
  })

  test('reason and the fixed flag are required, never defaulted', () => {
    expect(() => budgetRow.parse({ ...atLimit, reason: undefined })).toThrow()
    expect(() =>
      budgetRow.parse({ ...atLimit, categoryIsFixed: undefined }),
    ).toThrow()
    expect(() =>
      budgetRow.parse({ ...atLimit, categoryIsFixed: 'no' }),
    ).toThrow()
  })

  test('budgetCoverage is required, reuses the budgets contract and may be empty', () => {
    const coverage = dashboardSummaryDto.shape.budgetCoverage
    expect(coverage.element).toBe(budgetCoverageDto)
    expect(coverage.parse([])).toEqual([])
    expect(
      coverage.parse([
        {
          currency: 'INR',
          budgetedMinor: 42_68_305,
          unbudgetedMinor: 10_90_000,
          coveredPercent: 42_68_305 / 53_58_305,
        },
        // A month with no share to report.
        {
          currency: 'USD',
          budgetedMinor: 0,
          unbudgetedMinor: 0,
          coveredPercent: null,
        },
      ]),
    ).toHaveLength(2)
    expect(() =>
      coverage.parse([
        {
          currency: 'INR',
          budgetedMinor: 1,
          unbudgetedMinor: 1,
          coveredPercent: 1.5,
        },
      ]),
    ).toThrow()
    expect(() => coverage.parse(undefined)).toThrow()
  })
})

/* --------------------------------------------------------------------- *
 * BE-2 read tools: strict inputs (plan step 3, amended)
 * --------------------------------------------------------------------- */

const READ_VALID = {
  kind: 'expense' as const,
  from: '2026-12-01',
  to: '2026-12-31',
  category: ' Groceries ',
  q: 'market',
  amountMin: '10.00',
  amountMax: '500.50',
  cursor: 'MjAyNi0xMi0xMX4xMjM0',
}

describe('getTransactionsInput', () => {
  test('restricts reporting filters to spending and investment', () => {
    for (const reportingClassification of ['investment', 'spending']) {
      expect(
        getTransactionsInput.parse({ reportingClassification })
          .reportingClassification,
      ).toBe(reportingClassification)
    }
    expect(() =>
      getTransactionsInput.parse({ reportingClassification: 'income' }),
    ).toThrow()
    expect(() =>
      addTransactionInput.parse({
        ...VALID,
        reportingClassification: 'investment',
      }),
    ).toThrow()
  })

  test('an empty call is valid and defaults the limit to 10', () => {
    const parsed = getTransactionsInput.parse({})
    expect(parsed.limit).toBe(10)
    expect(parsed.kind).toBeUndefined()
    expect(parsed.category).toBeUndefined()
  })

  test('every filter rides along; category and q are trimmed; limit is kept', () => {
    const parsed = getTransactionsInput.parse({ ...READ_VALID, limit: 25 })
    expect(parsed.kind).toBe('expense')
    expect(parsed.from).toBe('2026-12-01')
    expect(parsed.to).toBe('2026-12-31')
    expect(parsed.category).toBe('Groceries')
    expect(parsed.q).toBe('market')
    expect(parsed.amountMin).toBe('10.00')
    expect(parsed.amountMax).toBe('500.50')
    expect(parsed.cursor).toBe('MjAyNi0xMi0xMX4xMjM0')
    expect(parsed.limit).toBe(25)
  })

  test('limit caps at 25 and floors at 1', () => {
    expect(() => getTransactionsInput.parse({ limit: 26 })).toThrow()
    expect(() => getTransactionsInput.parse({ limit: 0 })).toThrow()
    expect(() => getTransactionsInput.parse({ limit: 1.5 })).toThrow()
    expect(getTransactionsInput.parse({ limit: 1 }).limit).toBe(1)
  })

  test('amount bounds are RAW decimal strings — zero, signs and commas are rejected', () => {
    for (const bound of ['0', '0.00', '-5', '1,000.50', '₹50', '10.123']) {
      expect(() => getTransactionsInput.parse({ amountMin: bound })).toThrow()
    }
    expect(getTransactionsInput.parse({ amountMin: '0.01' }).amountMin).toBe(
      '0.01',
    )
  })

  test('impossible calendar days are rejected on from/to', () => {
    expect(() => getTransactionsInput.parse({ from: '2026-02-30' })).toThrow()
    expect(() => getTransactionsInput.parse({ to: '15/12/2026' })).toThrow()
    expect(() =>
      getTransactionsInput.parse({ from: '2026-12-11', to: '2026-12-11' }),
    ).not.toThrow()
  })

  test('strictness: unknown fields and category ids are rejected', () => {
    expect(() =>
      getTransactionsInput.parse({ ...READ_VALID, userId: 'x' }),
    ).toThrow()
    // The tool resolves NAMES, never ids — a categoryId is not on contract.
    expect(() =>
      getTransactionsInput.parse({ categoryId: crypto.randomUUID() }),
    ).toThrow()
    // And neither month (dashboard's own tool) nor tags leak in here.
    expect(() => getTransactionsInput.parse({ month: '2026-12' })).toThrow()
    expect(() => getTransactionsInput.parse({ tags: ['x'] })).toThrow()
  })
})

describe('dashboardSummaryInput', () => {
  test('an empty call is valid (month defaults server-side)', () => {
    expect(dashboardSummaryInput.parse({}).month).toBeUndefined()
  })

  test('accepts YYYY-MM only', () => {
    expect(dashboardSummaryInput.parse({ month: '2026-12' }).month).toBe(
      '2026-12',
    )
    expect(() => dashboardSummaryInput.parse({ month: '2026-13' })).toThrow()
    expect(() => dashboardSummaryInput.parse({ month: '2026-12-01' })).toThrow()
  })

  test('strictness: unknown fields are rejected', () => {
    expect(() =>
      dashboardSummaryInput.parse({ month: '2026-12', timeZone: 'UTC' }),
    ).toThrow()
  })
})
