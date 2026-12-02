/** Lower tiers expand first: 0 selected, 1 needs you, 2 working, 3 everything else. */
export type AutoFitUnit = {
  key: string
  tier: 0 | 1 | 2 | 3
  compactHeight: number
  expandedHeight: number
}

type AutoFitInput = {
  /** Cards in list order; a key repeats when one workspace renders in several sections. */
  units: readonly AutoFitUnit[]
  /** Everything that is not a card: headers, notices and the gaps between all rows. */
  fixedHeight: number
  viewportHeight: number
  margin: number
}

/**
 * The cards that render expanded: they fill the viewport by priority and stop at the first one that
 * would overflow it, so a longer list only ever takes room from the lowest-priority expanded card.
 * When even the all-compact list scrolls, nothing expands. A key expands in every section it
 * renders in, so it is budgeted once for the combined growth of all its occurrences.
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
  const byKey = new Map<string, { tier: number; growth: number }>()
  for (const unit of units) {
    const growth = Math.max(0, unit.expandedHeight - unit.compactHeight)
    const existing = byKey.get(unit.key)
    if (existing) {
      existing.growth += growth
      existing.tier = Math.min(existing.tier, unit.tier)
    } else {
      byKey.set(unit.key, { tier: unit.tier, growth })
    }
  }
  const byPriority = [...byKey.entries()]
    .map(([key, entry], index) => ({ key, ...entry, index }))
    .sort((left, right) => left.tier - right.tier || left.index - right.index)
  for (const { key, growth } of byPriority) {
    if (total + growth > budget) {
      break
    }
    total += growth
    expanded.add(key)
  }
  return expanded
}
