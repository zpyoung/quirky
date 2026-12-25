import { translate } from '@/i18n/i18n'
import type { BudgetQuality } from '../../../../packages/plugin-sdk/budget-reservations'
import { formatDollars, formatMicros } from '../../../../shared/fork-loops/loop-dollars'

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

export function operationCostText({
  costMicros,
  quality
}: {
  costMicros: number | null
  quality: BudgetQuality
}): string {
  if (costMicros === null) {
    return translate('fork.loops.adaptive.budget.quality.unavailable', 'Not measured')
  }
  switch (quality) {
    case 'reported':
      return formatMicros(costMicros)
    case 'estimated':
      return translate('fork.loops.adaptive.budget.quality.estimated', 'About {{amount}}', {
        amount: formatMicros(costMicros)
      })
    case 'partial':
      return translate('fork.loops.adaptive.budget.quality.partial', 'At least {{amount}}', {
        amount: formatMicros(costMicros)
      })
    case 'unavailable':
      return translate('fork.loops.adaptive.budget.quality.unavailable', 'Not measured')
  }
}
