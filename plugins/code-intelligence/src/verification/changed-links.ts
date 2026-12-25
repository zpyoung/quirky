import type { BehaviorChange, ChangeKind } from '../behavior/behavior-contract'
import { unnumbered } from '../mapping/indexed-code'
import type { AlternativeView } from '../mapping/mapping-contract'
import type { EvaluatedLink } from '../mapping/mapping-currency'

/** Without a symbol, the code of the file that belongs to no function. */
export type CodePlace = { path: string; symbol: string | null }

/** These name the outermost function only, and what is written inside it shared its fate. */
const WHOLE_FUNCTION: ReadonlySet<ChangeKind> = new Set([
  'function_added',
  'function_moved',
  'function_removed',
  'match_ambiguous'
])

export const isOfWholeFunction = ({ kind }: Pick<BehaviorChange, 'kind'>): boolean =>
  WHOLE_FUNCTION.has(kind)

type PlacedChange = Pick<BehaviorChange, 'capability' | 'match'> &
  Record<'before' | 'after', { site: CodePlace } | null>

/** Everywhere a change can stand for: the function on both sides, and every one it may have become. */
export function placesOfChange({ capability, before, after, match }: PlacedChange): CodePlace[] {
  const all = [capability, before?.site, after?.site, ...(match.candidates ?? [])]
  return [
    ...new Map(
      all.flatMap((site) => (site ? [[`${site.path}#${site.symbol ?? ''}`, site] as const] : []))
    ).values()
  ].map(({ path, symbol }) => ({ path, symbol }))
}

/** A place as a link stored it, and what that code is called in the index that is asked about. */
export type LinkedPlace = { was: CodePlace; now: CodePlace | null }

/** Where one place of a link was, where it is, and where its call leads. */
export function placesOfAlternative({
  path,
  symbol,
  leadsTo,
  now
}: AlternativeView): LinkedPlace[] {
  return [
    ...(path === null ? [] : [{ was: { path, symbol }, now }]),
    ...(leadsTo && 'path' in leadsTo ? [{ was: leadsTo, now: null }] : [])
  ]
}

/** The places of links that nobody rejected, each only where a person chose it. */
export function linkedPlaces(links: readonly EvaluatedLink[]): LinkedPlace[] {
  return links
    .filter(({ status }) => status.status !== 'rejected')
    .flatMap(({ alternatives, mapping: { choice } }) =>
      alternatives.filter((_, at) => choice === null || choice === at).flatMap(placesOfAlternative)
    )
}

const isIn = (symbol: string, outer: string): boolean =>
  symbol === outer || symbol.startsWith(`${outer}>`)

type Reach = 'cited' | 'unresolved' | null

/** `unresolved` for code of the file without a function, and for names that differ in a number only. */
function reachOf(changed: CodePlace, link: CodePlace, whole: boolean): Reach {
  if (changed.path !== link.path) {
    return null
  }
  if (changed.symbol === null || link.symbol === null) {
    return changed.symbol === null ? 'unresolved' : 'cited'
  }
  const isAt = (symbol: string, linked: string) =>
    isIn(symbol, linked) || (whole && isIn(linked, symbol))
  if (isAt(changed.symbol, link.symbol)) {
    return 'cited'
  }
  return isAt(unnumbered(changed.symbol), unnumbered(link.symbol)) ? 'unresolved' : null
}

/** Whether changed code is at a linked place. `later` is its name in the index that has `now`. */
export function reachOfPlaces(
  places: readonly CodePlace[],
  { was, now }: LinkedPlace,
  { later, whole }: { later: CodePlace | null; whole: boolean }
): Reach {
  const known = later && now && reachOf(later, now, whole)
  if (known) {
    // Both names are of one index, so another number is another function.
    return known === 'unresolved' && later.symbol !== null ? null : known
  }
  const found = places.flatMap((place) => {
    const reach = reachOf(place, was, whole) ?? (now && reachOf(place, now, whole))
    return reach ? [{ reach, isNamed: place.symbol !== null }] : []
  })
  return (found.find(({ isNamed }) => isNamed) ?? found[0])?.reach ?? null
}

/** `unresolved` when something changed near the link and nobody can say that it is the linked code. */
export function changeAtLink(change: BehaviorChange, links: readonly LinkedPlace[]): Reach {
  const { before, after, kind, match, capability } = change
  const named = { later: after?.site ?? null, whole: isOfWholeFunction(change) }
  // A stored name is of an earlier index, so the earlier name of the change says more.
  const places = [...(before ? [before.site] : []), ...placesOfChange(change)]
  const found = links.map((link) => reachOfPlaces(places, link, named)).filter(Boolean)
  if (found.length === 0) {
    return null
  }
  // A file that moved took all of its functions along.
  const isWholeFile = kind === 'function_moved' && capability.symbol === null
  return (isWholeFile || found.includes('cited')) && match.basis !== 'ambiguous'
    ? 'cited'
    : 'unresolved'
}
