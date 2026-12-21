/**
 * GET /api/export/transactions.csv — task 8.2, AC13.1–AC13.4 (PRD §F13).
 *
 * Session required (requireSession, Architecture §7); signed-out callers
 * get the same 401 JSON body as a protected server function. The query
 * string carries the LIST endpoint's filters verbatim (minus the
 * pagination-only `cursor`/`pageSize`, which are not part of this
 * contract): `month`, `kind`, `reportingClassification`, `paymentMethod`, `cardId`, `categoryId`, `categoryIds` (repeatable),
 * `tags` (repeatable), `amountMin`, `amountMax`, `from`, `to`, `q`,
 * `recurring=true|false`. The raw values are handed to the transactions
 * service, whose parseListFilters is the ONE authoritative parse — the
 * export can never drift from the list page it mirrors.
 *
 * Server-route imports stay DYNAMIC inside the handler (same pattern as
 * the cron route) so nothing server-only can leak into a client graph
 * through the route module. No filter text, amount or email is ever logged
 * here; failures map through toClientError (class only) to the shared
 * `{ code, message, requestId }` JSON body, because start.ts maps only
 * serverFn errors — a server route maps its own.
 */
import { createFileRoute } from '@tanstack/react-router'

const NO_STORE = { 'cache-control': 'no-store' } as const

/** Scalar filter params — the list contract minus cursor/pageSize. */
const SCALAR_PARAMS = [
  'month',
  'kind',
  'reportingClassification',
  'paymentMethod',
  'cardId',
  'categoryId',
  'amountMin',
  'amountMax',
  'from',
  'to',
  'q',
] as const

/** Repeatable filter params — one value per occurrence in the query string. */
const ARRAY_PARAMS = ['categoryIds', 'tags'] as const

type FilterInput = Record<string, string | string[] | boolean>

/**
 * URLSearchParams → the `listQuery` wire shape. An `=` with no value means
 * "absent" (a UI link can carry empty params); anything else is passed
 * through and the schema's strict parse rejects it with VALIDATION.
 */
function filtersFromSearchParams(params: URLSearchParams): FilterInput {
  const input: FilterInput = {}
  for (const name of SCALAR_PARAMS) {
    const value = params.get(name)
    if (value !== null && value !== '') input[name] = value
  }
  for (const name of ARRAY_PARAMS) {
    const values = params.getAll(name).filter((value) => value !== '')
    if (values.length > 0) input[name] = values
  }
  const recurring = params.get('recurring')
  if (recurring === 'true' || recurring === 'false') {
    input.recurring = recurring === 'true'
  } else if (recurring !== null && recurring !== '') {
    // Not a boolean on the wire — keep it so the schema rejects it.
    input.recurring = recurring
  }
  return input
}

export const Route = createFileRoute('/api/export/transactions.csv')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { requireSession } = await import('../../../server/server-fn')
          const { exportTransactionsCsv } =
            await import('../../../features/transactions/server/service')
          const user = await requireSession(request.headers)
          const { csv, filename } = await exportTransactionsCsv(
            { userId: user.id },
            filtersFromSearchParams(new URL(request.url).searchParams),
          )
          // Encode explicitly: the BOM is the body's first BYTES (AC13.2),
          // and a string body gets normalised somewhere on the wire (nitro
          // strips a leading U+FEFF), which would silently drop it.
          const body = new TextEncoder().encode(csv)
          return new Response(body, {
            headers: {
              'content-type': 'text/csv; charset=utf-8',
              'content-disposition': `attachment; filename="${filename}"`,
              ...NO_STORE,
            },
          })
        } catch (error) {
          const { toClientError } = await import('../../../lib/errors')
          const mapped = toClientError(error, crypto.randomUUID())
          return Response.json(mapped.body, {
            status: mapped.status,
            headers: NO_STORE,
          })
        }
      },
    },
  },
})
