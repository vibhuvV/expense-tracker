/**
 * Plain-language copy for the MCP OAuth scopes (plan step 2 + step 4).
 * The consent page and the Settings panel both render scope names, so the
 * wording lives here once. Unknown scopes must never be skipped silently —
 * renderers fall back to the raw scope string.
 */

export interface ScopeCopy {
  /** Short label for chips and list items. */
  title: string
  /** The one-sentence description the consent page shows per scope. */
  description: string
}

const DESCRIPTIONS: Record<string, ScopeCopy> = {
  'transactions:create': {
    title: 'Add transactions',
    description:
      'Add expense and income transactions to your account (one entry per message).',
  },
  'cards:read': {
    title: 'Read payment accounts',
    description:
      'Read your card names, issuers, last four digits, recorded balances and transaction card assignments.',
  },
  'transactions:edit': {
    title: 'Correct transaction payments',
    description:
      'Assign payment methods, correct refund status, and convert or undo reviewed card repayments.',
  },
  'transactions:read': {
    title: 'Read transactions and summaries',
    description:
      'Read your saved transactions and dashboard summaries — amounts, categories, dates, notes and tags — when you ask for them.',
  },
}

/** The scope the category-matching rule belongs to (the only write tool). */
export const CREATE_SCOPE = 'transactions:create'

/** Copy for a scope the app knows; `undefined` for anything else. */
export function scopeCopy(scope: string): ScopeCopy | undefined {
  return DESCRIPTIONS[scope]
}

/** Short label for a scope; the raw scope string when unknown. */
export function scopeLabel(scope: string): string {
  return DESCRIPTIONS[scope]?.title ?? scope
}

/** Where the "which category" rule is rendered, verbatim from the plan. */
export const CATEGORY_MATCHING_NOTE =
  'Entries must name one of your exact, active categories; nothing is saved when the category is unclear.'
