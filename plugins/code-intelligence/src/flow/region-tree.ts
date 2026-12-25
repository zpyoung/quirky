import type { RegionFact } from '../extraction/module-facts'

/** One `try` statement, by the numbers of its parts. */
export type TryStatement = { tried: number; handler: number | null; finalizer: number | null }

/** A region and everything around it in the same function, the innermost first. */
export function* regionsAround(
  regions: readonly RegionFact[],
  region: number | null
): Generator<number> {
  for (let at = region; at !== null; at = regions[at]!.region) {
    yield at
  }
}

/** Whether a region is another one or lies inside it. `null` is the function's own body. */
export function isWithin(
  regions: readonly RegionFact[],
  region: number | null,
  wanted: number | null
): boolean {
  if (wanted === null) {
    return true
  }
  for (const at of regionsAround(regions, region)) {
    if (at === wanted) {
      return true
    }
  }
  return false
}

/** The statement a `try`, `catch` or `finally` region belongs to. Null for any other region. */
export function tryStatementOf(regions: readonly RegionFact[], at: number): TryStatement | null {
  const { region: around, owner, kind } = regions[at]!
  const next = (from: number, kinds: readonly RegionFact['kind'][]) => {
    const found = regions.findIndex(
      (one, index) =>
        index > from && one.region === around && one.owner === owner && kinds.includes(one.kind)
    )
    return found === -1 ? null : found
  }
  if (kind !== 'try') {
    // The parts of one statement stand next to each other among the regions of a block.
    const tried =
      kind === 'catch' || kind === 'finally'
        ? regions.findLastIndex(
            (one, index) =>
              index < at && one.region === around && one.owner === owner && one.kind === 'try'
          )
        : -1
    return tried === -1 ? null : tryStatementOf(regions, tried)
  }
  const first = next(at, ['try', 'catch', 'finally'])
  if (first === null || regions[first]!.kind === 'try') {
    return { tried: at, handler: null, finalizer: null }
  }
  if (regions[first]!.kind === 'finally') {
    return { tried: at, handler: null, finalizer: first }
  }
  const second = next(first, ['try', 'finally'])
  return {
    tried: at,
    handler: first,
    finalizer: second !== null && regions[second]!.kind === 'finally' ? second : null
  }
}

/** The `catch` that takes what a region throws, or null when nothing in the function does. */
export function catcherOf(regions: readonly RegionFact[], region: number | null): number | null {
  for (const at of regionsAround(regions, region)) {
    const handler = regions[at]!.kind === 'try' ? tryStatementOf(regions, at)!.handler : null
    if (handler !== null) {
      return handler
    }
  }
  return null
}

/** Whether two regions are different answers to one question, so that no turn runs both. */
export function excludeEachOther(
  regions: readonly RegionFact[],
  left: number | null,
  right: number | null
): boolean {
  const answers = new Map(
    [...regionsAround(regions, left)].flatMap((at) => {
      const { guard } = regions[at]!
      return guard === null ? [] : [[guard, at] as const]
    })
  )
  return [...regionsAround(regions, right)].some((at) => {
    const { guard } = regions[at]!
    const other = guard === null ? undefined : answers.get(guard)
    return other !== undefined && other !== at
  })
}
