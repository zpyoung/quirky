/** Lower tiers expand first: 0 selected, 1 needs you, 2 working, 3 everything else. */
export type AutoFitUnit = {
  key: string
  tier: 0 | 1 | 2 | 3
  compactHeight: number
  expandedHeight: number
}

type AutoFitInput = {
  /** Cards in list order. */
  units: readonly AutoFitUnit[]
  /** Everything that is not a card: headers, notices and the gaps between all rows. */
  fixedHeight: number
  viewportHeight: number
  margin: number
}

/**
 * The cards that render expanded: they fill the viewport by priority and stop at the first one that
 * would overflow it, so a longer list only ever takes room from the lowest-priority expanded card.
 * When even the all-compact list scrolls, nothing expands.
 */
export function fitExpandedCards({
  units,
  fixedHeight,
  viewportHeight,
  margin
}: AutoFitInput): Set<string> {
  const expanded = new Set<string>()
  const budget = viewportHeight - margin
  let total = units.reduce((sum, unit) => sum + unit.compactHeight, fixedHeight)
  if (total > budget) {
    return expanded
  }
  const byPriority = units
    .map((unit, index) => ({ unit, index }))
    .sort((left, right) => left.unit.tier - right.unit.tier || left.index - right.index)
  for (const { unit } of byPriority) {
    const growth = Math.max(0, unit.expandedHeight - unit.compactHeight)
    if (total + growth > budget) {
      break
    }
    total += growth
    expanded.add(unit.key)
  }
  return expanded
}
