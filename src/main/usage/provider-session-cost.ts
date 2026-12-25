import type { AutomationRunUsage } from '../../shared/automations-types'

/**
 * What one provider session cost over every place it worked. `isPartial` when some of its tokens
 * have no price, so the cost is only a lower bound.
 */
export type ProviderSessionCost = { costUsd: number | null; isPartial: boolean }

/** `wholeSession` is only there when the lookup asked for it: automations store what they get. */
export type AutomationSessionUsage = AutomationRunUsage & { wholeSession?: ProviderSessionCost }

export function sumPrices(prices: readonly (number | null)[]): ProviderSessionCost {
  const known = prices.filter((price): price is number => price !== null)
  return {
    costUsd: known.length === 0 ? null : known.reduce((sum, price) => sum + price, 0),
    isPartial: known.length < prices.length
  }
}
