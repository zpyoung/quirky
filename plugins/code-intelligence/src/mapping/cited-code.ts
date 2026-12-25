import { functionsIn, nameOf, pathName } from '../behavior/function-matching'
import type { SourceRange } from '../extraction/module-facts'
import type { FlowNode, IndexedModule } from '../flow/indexed-modules'
import { codeOf, type FunctionCall, type IndexedCode } from './indexed-code'
import type { Alternative, CurrentPlace, Reached } from './mapping-contract'
import type { EvaluatedLink } from './mapping-currency'

type Place = { path: string; symbol: string }
type Cited = { path: string; range: SourceRange }

/** Lines that an answer cited, by the function they are in. */
export type CitedCode = {
  /** The position in the question. */
  at: number
  place: Place
  /** Set when the lines are one call of that function. */
  call: { at: number; to: Reached[] } | null
  /** Files of the function and of what the call leads to. */
  paths: string[]
  /** Digests of the functions around the lines and of what the call leads to. */
  codes: string[]
}

const sameRange = (a: SourceRange, b: SourceRange) => a.every((one, at) => one === b[at])

/** Names keep their numbers here, since both come from the same index. */
const isIn = (place: Place, outer: Place) =>
  place.path === outer.path &&
  (place.symbol === outer.symbol || place.symbol.startsWith(`${outer.symbol}>`))
const isSame = (a: Place, b: Place) => a.path === b.path && a.symbol === b.symbol

function functionOf(module: IndexedModule, range: SourceRange, code: IndexedCode): FlowNode | null {
  const call = module.facts.calls.find((one) => sameRange(one.range, range))
  // Two functions can share a line, and the call says which one it belongs to.
  return call
    ? (functionsIn(module).find(({ symbol }) => symbol === call.owner) ?? null)
    : code.functionAround(module, range[0], range[2])
}

/** What of these lines is inside a function of the index. */
export function citedCode(citations: readonly Cited[], code: IndexedCode): CitedCode[] {
  const callsIn = new Map<string, FunctionCall[]>()
  return citations.flatMap(({ path, range }, at) => {
    const module = code.modules.at(path)
    const node = module && functionOf(module, range, code)
    if (!node) {
      return []
    }
    const place = { path, symbol: nameOf(node) }
    const calls = callsIn.get(pathName(node)) ?? code.callsOf(node, false)
    callsIn.set(pathName(node), calls)
    const position = calls.findIndex((one) => sameRange(one.range, range))
    const call = position === -1 ? null : { at: position, to: calls[position]!.to }
    const around = functionsIn(module).filter((one) => isIn(place, { path, symbol: nameOf(one) }))
    const led = (call?.to ?? []).flatMap((to) => ('path' in to ? [to] : []))
    return [
      {
        at,
        place,
        call,
        paths: [path, ...led.map((to) => to.path)],
        codes: [...around.map(codeOf), ...led.flatMap((to) => to.code ?? [])]
      }
    ]
  })
}

/** Where a linked call leads now, which can have moved since the link was made. */
function ledFrom(
  { call, to }: Extract<Alternative, { is: 'call' }>,
  now: CurrentPlace | null,
  code: IndexedCode
): Place[] {
  const module = now && code.modules.at(now.path)
  const node = module && code.functionAt(module, now.symbol)
  const reached = node ? (code.callsOf(node, false)[call]?.to ?? []) : []
  return reached.flatMap((one) => ('path' in one && code.leadsTo(to, one) ? [one] : []))
}

/**
 * The positions of the cited lines that a link covers: inside a linked function, a call of it, the
 * linked call itself, or code that this call leads to. Other calls beside a linked one don't count.
 */
export function citedAt(
  { mapping, alternatives }: EvaluatedLink,
  cited: readonly CitedCode[],
  code: IndexedCode
): number[] {
  const chosen = mapping.alternatives.flatMap((stored, at) => {
    if (stored.is === 'nowhere' || (mapping.choice !== null && mapping.choice !== at)) {
      return []
    }
    const now = alternatives[at]!.now
    const led = stored.is === 'call' ? ledFrom(stored, now, code) : []
    return [{ call: stored.is === 'call' ? stored.call : null, own: now ?? stored.at, led }]
  })
  return cited.flatMap(({ at, place, call }) => {
    const leadsOnlyTo = (own: Place) =>
      call !== null && call.to.every((to) => 'path' in to && isSame(to, own))
    const isCovered = chosen.some((link) =>
      link.call === null
        ? isIn(place, link.own) || leadsOnlyTo(link.own)
        : (link.call === call?.at && isSame(place, link.own)) ||
          link.led.some((one) => isIn(place, one))
    )
    return isCovered ? [at] : []
  })
}
