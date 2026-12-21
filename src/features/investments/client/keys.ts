/** A preview can change after any ledger, budget, rule or category edit. */
export const investmentReviewKey = (userId: string) =>
  ['investment-review', userId] as const
