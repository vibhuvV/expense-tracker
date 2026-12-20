import { readFile, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

import {
  isPaymentCandidate,
  repairCommand,
  repairManifest,
  type RepairManifest,
} from '../features/transactions/repair-schema'
import { repairPayments } from '../features/transactions/server/repair'
import { listTransactions } from '../features/transactions/server/service'
import { paymentReview } from '../features/transactions/payment-review'
import { transactionKindSchema } from '../features/transactions/schema'
import { env } from '../lib/env'
import { AppError } from '../lib/errors'
import { formatMoney } from '../lib/money'
import { pool } from './client'

async function save(path: string, data: unknown) {
  await writeFile(path, JSON.stringify(data, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
}

async function scan(userId: string, month: string, path: string) {
  const items = []
  const review = []
  let cursor: string | undefined
  do {
    const page = await listTransactions(
      { userId },
      { month, kind: 'expense', recurring: false, cursor },
    )
    for (const row of page.items) {
      if (!isPaymentCandidate(row.category?.name ?? '', row.notes)) continue
      items.push({
        transactionId: row.id,
        cardId: null,
        expectedUpdatedAt: row.updatedAt,
        expectedCardRevision: null,
        revisionId: crypto.randomUUID(),
      })
      review.push({
        transactionId: row.id,
        date: row.date,
        amount: formatMoney(row.amountMinor, row.currency),
        categoryId: row.categoryId,
      })
    }
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  await save(path, { userId, items, review })
  console.log(
    'Scan complete. Review the private file before selecting payments.',
  )
}

async function preview(
  { userId, items }: RepairManifest,
  action: 'apply' | 'undo',
  retry = false,
) {
  const rows = await repairPayments({ userId }, items, 'preview')
  return paymentReview(rows, action, retry)
}

async function main() {
  const command = repairCommand.parse(process.argv.slice(2))
  if (command[0] === 'scan') return scan(command[1], command[2], command[3])
  const input: unknown = JSON.parse(await readFile(command[1], 'utf8'))
  if (command[0] === 'preview' || command[0] === 'preview-undo') {
    const { userId, items } = repairManifest.parse(input)
    const review = await preview(
      { userId, items },
      command[0] === 'preview' ? 'apply' : 'undo',
    )
    await save(command[2], { userId, items, review })
    console.log('Preview saved. No payments changed.')
    return
  }
  // The first release ships only the staged input contract. Even an operator
  // override cannot enable writes while live readers lack the transfer kind.
  if (
    !env.cardRepaymentWritesEnabled ||
    !transactionKindSchema.safeParse('transfer').success
  )
    throw new AppError('FORBIDDEN', 'Repayment writes are disabled.')
  if (!input || typeof input !== 'object' || !('review' in input))
    throw new AppError('VALIDATION', 'A preview file is required.')
  const { review, ...manifest } = input
  const { userId, items } = repairManifest.parse(manifest)
  const current = await preview({ userId, items }, command[0], true)
  if (!isDeepStrictEqual(review, current))
    throw new AppError('CONFLICT', 'Preview changed. Generate a fresh preview.')
  await repairPayments({ userId }, items, command[0])
  console.log('Payment repair completed.')
}

try {
  await main()
} catch (error) {
  console.error(
    error instanceof AppError
      ? error.message
      : 'Repair failed. Check the command, file, database and release prerequisites.',
  )
  process.exitCode = 1
} finally {
  await pool.end()
}
