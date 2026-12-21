import { createHash } from 'node:crypto'
import type { Scope } from '../../../db/owned'
import { AppError } from '../../../lib/errors'
import { reviewDecision } from '../schema'
import * as repo from './repo'

async function preview(tx: Parameters<typeof repo.snapshot>[0], scope: Scope) {
  const data = await repo.snapshot(tx, scope)
  if (!data) throw new AppError('NOT_FOUND', 'Account not found.')
  // Bind approval to this user's exact preview, including category flags and exclusions.
  const token = createHash('sha256')
    .update(JSON.stringify([scope.userId, data]))
    .digest('hex')
  return {
    ...data,
    token,
    rows: data.rows.map((row) => ({
      ...row,
      selected: row.saved || (!data.reviewed && row.flagged),
    })),
  }
}

export function reviewInvestments(scope: Scope) {
  return repo.withSnapshot((tx) => preview(tx, scope))
}

export function applyReview(scope: Scope, input: unknown, now: Date) {
  const result = reviewDecision.safeParse(input)
  if (!result.success)
    throw new AppError('VALIDATION', 'Check the review selections.')
  const decision = result.data
  return repo.withSnapshot(async (tx) => {
    if (decision.enabled) {
      const current = await preview(tx, scope)
      if (current.token !== decision.token)
        throw new AppError(
          'CONFLICT',
          'Records changed. Review the latest preview.',
        )
      const excluded = new Set(decision.excludedIds)
      const archive = new Set(decision.archiveBudgetIds)
      const ids = new Set(current.rows.map((row) => row.id))
      const budgets = new Set(current.budgets.map((row) => row.id))
      if (
        [...excluded].some((id) => !ids.has(id)) ||
        [...archive].some((id) => !budgets.has(id))
      )
        throw new AppError('VALIDATION', 'Select only reviewed records.')
      for (const value of [true, false]) {
        const changed = current.rows.filter(
          (row) => row.saved !== value && !excluded.has(row.id) === value,
        )
        for (let start = 0; start < changed.length; start += 500) {
          await repo.classify(
            tx,
            scope,
            changed.slice(start, start + 500).map((row) => row.id),
            value,
            now,
          )
        }
      }
      const targets = [...archive]
      for (let start = 0; start < targets.length; start += 500)
        await repo.archive(tx, scope, targets.slice(start, start + 500), now)
    }
    await repo.setReporting(tx, scope, decision.enabled)
  })
}
