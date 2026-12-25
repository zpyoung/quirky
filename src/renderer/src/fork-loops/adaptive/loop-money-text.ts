import { translate } from '@/i18n/i18n'

export function microsText(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`
}

/** A total nobody could finish measuring reads as a floor, and one nobody measured as unknown. */
export function partialCostText(spentUsd: number | null): string {
  return spentUsd === null
    ? translate('fork.loops.adaptive.budget.unknownCost', "Unknown. Some usage wasn't measured.")
    : translate(
        'fork.loops.adaptive.budget.atLeast',
        "At least {{amount}}. Some usage wasn't measured.",
        { amount: `$${spentUsd.toFixed(2)}` }
      )
}
