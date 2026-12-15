/**
 * Card link builder (Architecture §8: every card links where the user can
 * act). The transactions page's URL filters are `month`, `kind` and
 * `categoryId` (features/transactions/schema.ts listQuery) — cards link
 * straight into a pre-filtered list.
 */
export function transactionsLink(month: string, categoryId?: string): string {
  const params = new URLSearchParams({ month })
  if (categoryId !== undefined) params.set('categoryId', categoryId)
  params.set('kind', 'expense')
  return `/transactions?${params.toString()}`
}

/** The budgets page carries its month in the URL (task 6.2) — budget cards
 * link straight into the month that triggered them. */
export function budgetsLink(month: string): string {
  const params = new URLSearchParams({ month })
  return `/budgets?${params.toString()}`
}
