import type { FlowNode } from '../flow/indexed-modules'
import type { Outcome, SideName } from './behavior-contract'
import { citeOf, siteOfStep, unknownsOf, type FoundChange, type FoundSide } from './found-change'
import {
  nameOf,
  pathName,
  type AmbiguousMatch,
  type FunctionMatches,
  type FunctionPair
} from './function-matching'
import type { FunctionSteps, Step, Translate } from './function-steps'

type StepsOfSides = Record<SideName, FunctionSteps>

/** What a step does that others can notice. A return means little without the rest of its function. */
function isEffect({ kind }: Step): boolean {
  return kind !== 'return' && kind !== 'await'
}

function siteOf(node: FlowNode) {
  const { module, range } = citeOf(node)
  return { path: module.path, range }
}

function isInside(node: FlowNode, outer: FlowNode): boolean {
  return nameOf(node).startsWith(`${nameOf(outer)}>`)
}

function sideOf(node: FlowNode, steps: readonly { node: FlowNode; step: Step }[]): FoundSide {
  return {
    node,
    conditions: [],
    cites: [
      citeOf(node),
      ...steps.map((one) => ({
        module: one.node.module,
        range: one.step.range,
        role: 'step' as const
      }))
    ]
  }
}

/** Functions that only one source has, each with the callbacks written inside it. */
function loneFunctions(
  side: SideName,
  nodes: readonly FlowNode[],
  steps: FunctionSteps
): FoundChange[] {
  const change = side === 'before' ? 'removed' : 'added'
  // File by file, because comparing every function of two sources with every other takes minutes.
  const byModule = Map.groupBy(nodes, ({ module }) => module)
  const outer = [...byModule.values()].flatMap((own) =>
    own
      .filter((node) => !own.some((other) => isInside(node, other)))
      .map((node) => ({ node, inner: own.filter((other) => isInside(other, node)) }))
  )
  return outer.flatMap(({ node, inner }): FoundChange[] => {
    const found = [node, ...inner].flatMap((one) =>
      steps.of(one).flatMap((step) => (isEffect(step) ? [{ node: one, step }] : []))
    )
    // Around a callback, the function is still there and its own change shows this one. Of a file
    // with functions, the top-level code only counts when it does something.
    const shown =
      node.symbol === null
        ? node.module.facts.symbols.some(({ code }) => code !== undefined)
        : nameOf(node).includes('>')
    if (shown && found.length === 0) {
      return []
    }
    const own = sideOf(node, found)
    const writes = found.some(({ step }) => step.kind === 'write' || step.kind === 'delete')
    return [
      {
        kind: `function_${change}`,
        basis: 'none',
        before: side === 'before' ? own : null,
        after: side === 'after' ? own : null,
        outcomes: [
          {
            kind: 'function',
            name: nameOf(node) || node.module.path,
            change,
            [side]: siteOf(node)
          },
          ...found.map((one): Outcome => ({
            kind: one.step.kind,
            name: one.step.name,
            change,
            [side]: siteOfStep(one.node.module, one.step)
          }))
        ],
        outside: found.some(({ step }) => step.outside),
        inferred:
          writes && side === 'after'
            ? [
                {
                  claim: 'write_newly_reachable',
                  basis: 'conditional',
                  assumptions: ['function_is_called']
                }
              ]
            : [],
        unknowns: found.flatMap((one) => unknownsOf(side, one.node.module, [one.step]))
      }
    ]
  })
}

function movedFunctions(pairs: readonly FunctionPair[]): FoundChange[] {
  const moved = pairs.filter(({ before, after }) => pathName(before) !== pathName(after))
  // A function goes with the file or the function around it, so only the outermost one says so.
  const byModule = Map.groupBy(moved, ({ before }) => before.module)
  const outer = moved.filter(
    ({ before, after }) =>
      !byModule
        .get(before.module)!
        .some(
          (one) =>
            one.before !== before &&
            one.after.module === after.module &&
            (one.before.symbol === null || isInside(before, one.before))
        )
  )
  return outer.map(({ before, after, basis }) => ({
    kind: 'function_moved',
    basis,
    before: sideOf(before, []),
    after: sideOf(after, []),
    outcomes: [
      {
        kind: 'function',
        name: nameOf(after) || after.module.path,
        change: 'moved',
        before: siteOf(before),
        after: siteOf(after)
      }
    ],
    outside: false,
    inferred: [],
    unknowns:
      basis === 'similar' ? [{ side: 'after' as const, reason: 'matched_by_similarity' }] : []
  }))
}

/** Steps that nothing on the other side has, however the functions belong together. */
function unmatched(
  { before, after }: AmbiguousMatch,
  steps: StepsOfSides,
  translate: Translate
): { side: SideName; node: FlowNode; step: Step }[] {
  const list = (side: SideName, nodes: readonly FlowNode[]) =>
    nodes.flatMap((node) =>
      steps[side]
        .of(node, side === 'before' ? translate : undefined)
        .flatMap((step) => (isEffect(step) ? [{ side, node, step }] : []))
    )
  const earlier = list('before', before)
  const later = list('after', after)
  const left = Map.groupBy(later, ({ step }) => step.key)
  const gone = earlier.filter(({ step }) => left.get(step.key)?.pop() === undefined)
  return [...gone, ...[...left.values()].flat()]
}

function ambiguousMatch(
  match: AmbiguousMatch,
  steps: StepsOfSides,
  translate: Translate
): FoundChange {
  const { before, after } = match
  const rest = unmatched(match, steps, translate)
  const own = (side: SideName, nodes: readonly FlowNode[]) =>
    nodes.length === 1
      ? sideOf(
          nodes[0]!,
          rest.filter((one) => one.side === side)
        )
      : null
  const [one] = before.length === 1 ? before : after
  return {
    kind: 'match_ambiguous',
    basis: 'ambiguous',
    candidates: (before.length === 1 ? after : before).map((node) => ({
      side: before.length === 1 ? 'after' : 'before',
      node
    })),
    before: own('before', before),
    after: own('after', after),
    outcomes: [
      {
        kind: 'function',
        name: nameOf(one!),
        change: 'touched',
        [before.length === 1 ? 'before' : 'after']: siteOf(one!)
      },
      ...rest.map(({ side, node, step }): Outcome => ({
        kind: step.kind,
        name: step.name,
        change: side === 'before' ? 'removed' : 'added',
        [side]: siteOfStep(node.module, step)
      }))
    ],
    outside: rest.some(({ step }) => step.outside),
    inferred: [],
    unknowns: []
  }
}

/** What happened to whole functions: gone, new, elsewhere, or split so that nobody can tell. */
export function functionChanges(
  { pairs, ambiguous, removed, added, translate }: FunctionMatches,
  steps: StepsOfSides
): FoundChange[] {
  return [
    ...ambiguous.map((match) => ambiguousMatch(match, steps, translate)),
    ...loneFunctions('before', removed, steps.before),
    ...loneFunctions('after', added, steps.after),
    ...movedFunctions(pairs)
  ]
}
