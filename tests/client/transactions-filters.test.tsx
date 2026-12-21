import { cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouter,
  useSearch,
} from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

// The REAL page and the REAL URL schema/helpers — the route file itself
// cannot be imported here (createFileRoute modules carry an implicit
// __root__ parent, which duplicates the tree's root), so this test mounts
// the page through a manually created route built from the same
// transactionsSearchSchema and the same navigation helpers the production
// route delegates to. Server RPCs and the session are mocked out so the
// Start server graph never loads (same pattern as the other client tests).
import type { ListQuery } from '../../src/features/transactions/schema'
import {
  getAppToday,
  listTransactions,
} from '../../src/features/transactions/server/functions'
import type { TransactionsSearch } from '../../src/features/transactions/client/filters'
import {
  applyKindChange,
  applyMonthChange,
  clearFilters,
  encodeFilters,
  mergeFilters,
  toQueryFilters,
  transactionsCsvHref,
  transactionsSearchSchema,
} from '../../src/features/transactions/client/filters'
import { TransactionsPage } from '../../src/features/transactions/components/transactions-page'
import { monthOf } from '../../src/components/format'

const { fixtures } = vi.hoisted(() => {
  const groceriesId = '11111111-1111-4111-8111-111111111111'
  const salaryId = '22222222-2222-4222-8222-222222222222'
  const categories = [
    {
      id: groceriesId,
      name: 'Groceries',
      kind: 'expense',
      icon: 'shopping-basket',
      color: '#16a34a',
      isFixed: false,
      isArchived: false,
      isSeed: true,
      isInvestment: false,
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: salaryId,
      name: 'Salary',
      kind: 'income',
      icon: 'banknote',
      color: '#2563eb',
      isFixed: false,
      isArchived: false,
      isSeed: true,
      isInvestment: false,
      sortOrder: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ]
  return { fixtures: { groceriesId, salaryId, categories } }
})

const CAT_GROCERIES = fixtures.groceriesId
const CAT_SALARY = fixtures.salaryId
const CATEGORIES = fixtures.categories

const USER = 'user-1'
const TODAY = '2026-03-15'

vi.mock('../../src/features/payment-cards/server/functions', () => ({
  listPaymentCards: vi.fn().mockResolvedValue({
    asOf: '2026-06-15',
    items: [],
    nextCursor: null,
    entryEnabled: false,
  }),
}))

vi.mock('../../src/features/transactions/server/functions', () => ({
  getAppToday: vi.fn(() => Promise.resolve(TODAY)),
  getRecentSpending: vi.fn(async () => ({
    today: 0,
    lastSevenDays: 0,
    currency: 'INR',
  })),
  listTransactions: vi.fn(() =>
    Promise.resolve({ items: [], nextCursor: null }),
  ),
  listTrash: vi.fn(() => Promise.resolve({ items: [], nextCursor: null })),
  listRevisions: vi.fn(() => Promise.resolve([])),
  createTransaction: vi.fn(),
  updateTransaction: vi.fn(),
  softDeleteTransaction: vi.fn(),
}))
vi.mock('../../src/features/categories/client/queries', () => ({
  categoriesQuery: (userId: string, filters: { kind?: string }) => ({
    queryKey: ['categories', userId, filters],
    queryFn: () =>
      Promise.resolve(
        filters.kind === undefined
          ? CATEGORIES
          : CATEGORIES.filter((c) => c.kind === filters.kind),
      ),
  }),
}))
vi.mock('../../src/features/auth/client/auth-client', () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: USER, investmentReporting: true } },
    }),
  },
}))

const rootRoute = createRootRoute({ component: () => <Outlet /> })

/**
 * Mirrors the production route wiring with the same schema and the same
 * navigation helpers. The router hooks run in their loose (`strict: false`)
 * mode — the manual test route cannot infer the search types through the
 * app's generated route registration — and the schema parses the raw params,
 * exactly what the typed production path does implicitly.
 */
function TransactionsTestRoute() {
  const router = useRouter()
  const search = transactionsSearchSchema.parse(useSearch({ strict: false }))
  const { today } = transactionsRoute.useLoaderData()
  const currentMonth = monthOf(today)
  const filters = toQueryFilters(search, currentMonth)
  // Navigation goes through the history — the router re-runs
  // validateSearch on the resulting URL exactly as on a reload. (The
  // generated route registration makes router.navigate's static search
  // constraint unresolvable inside a test file; the helpers' URL semantics
  // are pinned by the pure tests below instead.)
  const push = (next: TransactionsSearch) => {
    const params = new URLSearchParams()
    // The validated output's static type omits undefined (zod's .catch),
    // though absent params are undefined at runtime — hence the annotation.
    const entries: Array<[string, string | boolean | undefined]> =
      Object.entries(next)
    for (const [key, value] of entries) {
      if (value !== undefined) params.set(key, String(value))
    }
    const query = params.toString()
    router.history.push(`/transactions${query === '' ? '' : `?${query}`}`)
  }
  return (
    <TransactionsPage
      userId={USER}
      today={today}
      month={search.month ?? currentMonth}
      filters={filters}
      onMonthChange={(next) => {
        push(applyMonthChange(search, next, currentMonth))
      }}
      onKindChange={(next) => {
        push(applyKindChange(search, next))
      }}
      onFiltersChange={(next) => {
        push(encodeFilters(next))
      }}
      onClearFilters={() => {
        push(clearFilters(search))
      }}
    />
  )
}

const transactionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/transactions',
  validateSearch: zodValidator(transactionsSearchSchema),
  loader: async () => ({ today: await getAppToday() }),
  component: TransactionsTestRoute,
})
const routeTree = rootRoute.addChildren([transactionsRoute])

/** Renders the real route at a URL (memory history) and returns the router. */
function renderTransactions(initialUrl: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialUrl] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

beforeEach(() => {
  vi.mocked(listTransactions).mockClear()
  vi.mocked(getAppToday).mockClear()
})

afterEach(cleanup)

test('a numeric search term survives the router round-trip', async () => {
  // Regression: the router JSON-parses "q=250" into the number 250 — the
  // schema must keep it as text instead of silently dropping the filter.
  renderTransactions('/transactions?q=250')

  await expect.element(page.getByText('Search: 250')).toBeVisible()
})

test('a deep-linked ?categoryId= renders a chip naming the category (BACKLOG #38)', async () => {
  renderTransactions(`/transactions?categoryId=${CAT_GROCERIES}`)

  await expect
    .element(page.getByRole('list', { name: 'Active filters' }))
    .toBeVisible()
  await expect.element(page.getByText('Category: Groceries')).toBeVisible()

  // The list query itself is pre-filtered too — the chip is not just cosmetic.
  expect(
    vi
      .mocked(listTransactions)
      .mock.calls.some(([input]) => input.data.categoryId === CAT_GROCERIES),
  ).toBe(true)

  // With a search filter active an empty list means "no match" (AC12.2).
  await expect
    .element(
      page.getByRole('heading', {
        name: 'No transactions match the current filters',
      }),
    )
    .toBeVisible()
})

test('the search box debounces its value into the URL', async () => {
  const router = renderTransactions('/transactions')

  await page.getByRole('searchbox', { name: 'Search' }).fill('coffee')

  // The chip appears once the debounce commits…
  await expect.element(page.getByText('Search: coffee')).toBeVisible()
  // …and the URL is the state (shareable/reloadable).
  await vi.waitFor(() => {
    expect(router.history.location.search).toContain('q=coffee')
  })
})

test('dismissing a chip removes only that filter', async () => {
  const router = renderTransactions(
    `/transactions?q=tea&amountMin=500&tags=work`,
  )

  await expect.element(page.getByText('Search: tea')).toBeVisible()
  await expect.element(page.getByText('Min ₹500.00')).toBeVisible()
  await expect.element(page.getByText('Tag: work')).toBeVisible()

  await page.getByRole('button', { name: 'Remove filter: Tag: work' }).click()

  await vi.waitFor(() => {
    expect(router.history.location.search).not.toContain('tags=')
  })
  expect(router.history.location.search).toContain('q=tea')
  // amountMin may be type-quoted by the router's JSON round-trip — the
  // schema reads both forms; the filter itself must survive.
  expect(router.history.location.search).toContain('amountMin=')
  await expect.element(page.getByText('Search: tea')).toBeVisible()
  await expect.element(page.getByText('Min ₹500.00')).toBeVisible()
  await expect.element(page.getByText('Tag: work')).not.toBeInTheDocument()
})

test('Clear filters strips every filter param down to the bare month', async () => {
  const router = renderTransactions(
    `/transactions?month=2026-02&q=tea&recurring=true&tags=work&amountMax=99`,
  )

  await page.getByRole('button', { name: 'Clear filters' }).first().click()

  await vi.waitFor(() => {
    expect(router.history.location.search).toBe('?month=2026-02')
  })
  // The chip row and the search draft reset with the URL.
  await expect
    .element(page.getByRole('list', { name: 'Active filters' }))
    .not.toBeInTheDocument()
  await expect
    .element(page.getByRole('searchbox', { name: 'Search' }))
    .toHaveValue('')
})

test('the Export CSV link carries the current filters (AC13.3)', async () => {
  renderTransactions(
    `/transactions?month=2026-02&q=tea&categoryIds=${CAT_GROCERIES},${CAT_SALARY}`,
  )

  // Address-bar arrays are comma-joined, but the export link expands them
  // to the backend's repeatable-param contract.
  await expect
    .element(page.getByRole('link', { name: 'Export CSV' }))
    .toHaveAttribute(
      'href',
      `/api/export/transactions.csv?month=2026-02&categoryIds=${CAT_GROCERIES}&categoryIds=${CAT_SALARY}&q=tea`,
    )
})

test('mergeFilters enforces month XOR range both ways', () => {
  const ranged = mergeFilters(
    { month: '2026-03', q: 'tea' },
    {
      from: '2026-03-01',
    },
  )
  expect(ranged.month).toBeUndefined()
  expect(ranged.from).toBe('2026-03-01')
  expect(ranged.q).toBe('tea')

  const backToMonth = mergeFilters(ranged, { month: '2026-04' })
  expect(backToMonth.month).toBe('2026-04')
  expect(backToMonth.from).toBeUndefined()
  expect(backToMonth.to).toBeUndefined()
})

test('month navigation replaces a range and drops the deep-linked category', () => {
  const next = applyMonthChange(
    {
      month: '2026-02',
      from: '2026-02-01',
      categoryId: CAT_GROCERIES,
      q: 'tea',
    },
    '2026-03',
    '2026-03',
  )
  expect(next.month).toBeUndefined() // 2026-03 IS the default month
  expect(next.from).toBeUndefined()
  expect(next.categoryId).toBeUndefined()
  expect(next.q).toBe('tea') // month-independent filters stay

  const keepingMonth = applyMonthChange(
    { month: '2026-02' },
    '2026-04',
    '2026-03',
  )
  expect(keepingMonth.month).toBe('2026-04')
})

test('the kind switch drops the deep-linked category but keeps the rest', () => {
  const next = applyKindChange(
    { kind: 'expense', categoryId: CAT_GROCERIES, q: 'tea', recurring: 'true' },
    'income',
  )
  expect(next.kind).toBe('income')
  expect(next.categoryId).toBeUndefined()
  expect(next.q).toBe('tea')
  expect(next.recurring).toBe('true')
})

test('clearFilters leaves the bare month view', () => {
  expect(
    clearFilters({
      month: '2026-02',
      kind: 'expense',
      q: 'tea',
      tags: 'work',
      recurring: 'true',
      amountMin: '500',
    }),
  ).toEqual({ month: '2026-02' })
  // On the default month the URL is completely bare.
  expect(clearFilters({ q: 'tea' })).toEqual({ month: undefined })
})

test('a crossing range bound is dropped on the side that did not change', () => {
  const next = mergeFilters(
    { from: '2026-03-10', to: '2026-03-20' },
    { from: '2026-03-25' }, // after the current to
  )
  expect(next.from).toBe('2026-03-25')
  expect(next.to).toBeUndefined()
})

test('the search schema reads comma-joined arrays and degrades garbage', () => {
  const parsed = transactionsSearchSchema.parse({
    month: '2026-03',
    categoryId: CAT_GROCERIES,
    categoryIds: `${CAT_GROCERIES},${CAT_SALARY}`,
    tags: 'work, lunch',
    amountMin: '1,250.50',
    recurring: 'true',
    q: 'tea',
  })
  expect(parsed.categoryIds).toBe(`${CAT_GROCERIES},${CAT_SALARY}`)
  expect(parsed.tags).toBe('work, lunch')
  // RAW rupee strings pass through untouched — no client-side parsing.
  expect(parsed.amountMin).toBe('1,250.50')
  // No transform: the raw param is kept and normalised later (toQueryFilters).
  expect(parsed.recurring).toBe('true')
  expect(toQueryFilters(parsed, '2026-03').recurring).toBe(true)

  // The router JSON-parses numeric-looking params into real numbers.
  expect(transactionsSearchSchema.parse({ amountMin: 500 }).amountMin).toBe(
    '500',
  )
  // …so a numeric SEARCH TERM must survive a reload too.
  expect(transactionsSearchSchema.parse({ q: 250 }).q).toBe('250')
  expect(transactionsSearchSchema.parse({ tags: 2026 }).tags).toBe('2026')

  // Malformed params degrade to absent instead of breaking the page.
  expect(
    transactionsSearchSchema.parse({ month: 'nope' }).month,
  ).toBeUndefined()
  expect(
    transactionsSearchSchema.parse({ categoryIds: 'not-a-uuid' }).categoryIds,
  ).toBeUndefined()
  expect(
    transactionsSearchSchema.parse({ amountMin: 'abc' }).amountMin,
  ).toBeUndefined()
  expect(
    transactionsSearchSchema.parse({ from: '2026-02-30' }).from,
  ).toBeUndefined() // not a real day
})

test('toQueryFilters resolves the month default and splits arrays', () => {
  const monthOnly = toQueryFilters({ q: 'tea' }, '2026-03')
  expect(monthOnly.month).toBe('2026-03')
  expect(monthOnly.categoryIds).toBeUndefined()

  const withLists = toQueryFilters(
    { categoryIds: `${CAT_GROCERIES},${CAT_SALARY}`, tags: 'work' },
    '2026-03',
  )
  expect(withLists.categoryIds).toEqual([CAT_GROCERIES, CAT_SALARY])
  expect(withLists.tags).toEqual(['work'])

  const ranged = toQueryFilters({ from: '2026-03-01' }, '2026-03')
  expect(ranged.month).toBeUndefined() // month XOR range, by construction
})

test('encodeFilters comma-joins arrays for the page URL', () => {
  expect(
    encodeFilters({
      month: '2026-03',
      categoryIds: [CAT_GROCERIES, CAT_SALARY],
      tags: ['x', 'y'],
      recurring: true,
      q: 'tea',
    }),
  ).toEqual({
    month: '2026-03',
    categoryIds: `${CAT_GROCERIES},${CAT_SALARY}`,
    tags: 'x,y',
    recurring: true,
    q: 'tea',
  })
})

test('the CSV href expands arrays to repeated params and drops pagination', () => {
  // Confirmed task-8.2 contract: repeatable keys, NOT comma-joined — and
  // the list query's cursor/pageSize must never leak into the link.
  const paginated: ListQuery & { cursor: string; pageSize: number } = {
    month: '2026-03',
    categoryIds: [CAT_GROCERIES, CAT_SALARY],
    tags: ['x', 'y'],
    recurring: true,
    q: 'tea',
    cursor: 'abc',
    pageSize: 50,
  }
  expect(transactionsCsvHref(paginated)).toBe(
    `/api/export/transactions.csv?month=2026-03&categoryIds=${CAT_GROCERIES}&categoryIds=${CAT_SALARY}&tags=x&tags=y&q=tea&recurring=true`,
  )
  expect(transactionsCsvHref({})).toBe('/api/export/transactions.csv')
})

test('payment method is visible and clearable with the filters panel closed', async () => {
  const router = renderTransactions('/transactions?paymentMethod=unknown')
  const method = page.getByRole('combobox', { name: 'Payment method' })
  await expect.element(method).toHaveValue('unknown')
  await method.selectOptions('Cash & Bank')
  await vi.waitFor(() =>
    expect(router.history.location.search).toContain('paymentMethod=cash_bank'),
  )
  await page.getByRole('button', { name: 'Clear filters' }).first().click()
  await expect.element(method).toHaveValue('')
})

test('investment filter persists in the URL, query and export until switching to income', async () => {
  const router = renderTransactions('/transactions?month=2026-02')
  const report = page.getByRole('combobox', { name: 'Reporting' })
  await report.selectOptions('Investment')
  await vi.waitFor(() => {
    expect(router.history.location.search).toContain(
      'reportingClassification=investment',
    )
    expect(
      vi.mocked(listTransactions).mock.calls.at(-1)?.[0].data,
    ).toMatchObject({ month: '2026-02', reportingClassification: 'investment' })
  })
  expect(
    transactionsCsvHref({
      month: '2026-02',
      reportingClassification: 'investment',
    }),
  ).toContain('reportingClassification=investment')
  await page.getByRole('tab', { name: 'Income' }).click()
  await expect.element(report).toHaveValue('')
})
