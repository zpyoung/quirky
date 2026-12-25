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

/** Where one place of a link was, where it is, and where its call leads. */
export function placesOfAlternative({ path, symbol, leadsTo, now }: AlternativeView): CodePlace[] {
  return [
    ...(path === null ? [] : [{ path, symbol }]),
    ...(now ? [now] : []),
    ...(leadsTo && 'path' in leadsTo ? [leadsTo] : [])
  ]
}

/** The places of links that nobody rejected, each only where a person chose it. */
export function linkedPlaces(links: readonly EvaluatedLink[]) {
  return links
    .filter(({ status }) => status.status !== 'rejected')
    .flatMap(({ alternatives, mapping: { choice } }) =>
      alternatives.filter((_, at) => choice === null || choice === at).flatMap(placesOfAlternative)
    )
}

function isIn(symbol: string, outer: string): boolean {
  const [name, around] = [unnumbered(symbol), unnumbered(outer)]
  return name === around || name.startsWith(`${around}>`)
}

/** Whether a changed place is linked code or inside it. A place without a symbol is near all of its file. */
export function isAtLink(changed: CodePlace, link: CodePlace, whole: boolean): boolean {
  if (changed.path !== link.path) {
    return false
  }
  return (
    changed.symbol === null ||
    link.symbol === null ||
    isIn(changed.symbol, link.symbol) ||
    (whole && isIn(link.symbol, changed.symbol))
  )
}

/** `unresolved` when something changed near the link and nobody can say that it is the linked code. */
export function changeAtLink(
  change: BehaviorChange,
  links: readonly CodePlace[]
): 'cited' | 'unresolved' | null {
  const whole = isOfWholeFunction(change)
  const near = placesOfChange(change).filter((place) =>
    links.some((link) => isAtLink(place, link, whole))
  )
  if (near.length === 0) {
    return null
  }
  // A file that moved took all of its functions along.
  const named = change.kind === 'function_moved' || near.some(({ symbol }) => symbol !== null)
  return named && change.match.basis !== 'ambiguous' ? 'cited' : 'unresolved'
}
