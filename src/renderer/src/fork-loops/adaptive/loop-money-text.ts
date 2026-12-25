import { translate } from '@/i18n/i18n'
import { formatDollars } from '../../../../shared/fork-loops/loop-dollars'

/** A total nobody could finish measuring reads as a floor, and one nobody measured as unknown. */
export function partialCostText(spentUsd: number | null): string {
  return spentUsd === null
    ? translate('fork.loops.adaptive.budget.unknownCost', "Unknown. Some usage wasn't measured.")
    : translate(
        'fork.loops.adaptive.budget.atLeast',
        "At least {{amount}}. Some usage wasn't measured.",
        { amount: formatDollars(spentUsd) }
      )
}
