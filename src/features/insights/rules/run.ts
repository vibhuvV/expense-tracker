/**
 * The insight-rule runner (Architecture §8): composes the pure rules over
 * one read model in a stable order (spikes → budget warnings → large
 * transactions → fastest growth → savings-rate drop), caps the list, and
 * hands the result to the SQL layer verbatim. PURE — no SQL, no framework.
 */
import type { InsightCard, InsightsReadModel } from '../schema'
import { budgetWarningRule } from './budget-warning'
import { categorySpikeRule } from './category-spike'
import { fastestGrowingRule } from './fastest-growing'
import { largeTransactionRule } from './large-transaction'
import { savingsRateDropRule } from './savings-rate'
import { MAX_CARDS } from './thresholds'

export function runInsightRules(model: InsightsReadModel): InsightCard[] {
  return [
    ...categorySpikeRule(model),
    ...budgetWarningRule(model),
    ...largeTransactionRule(model),
    ...fastestGrowingRule(model),
    ...savingsRateDropRule(model),
  ].slice(0, MAX_CARDS)
}
