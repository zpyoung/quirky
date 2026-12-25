import { nameOf, pathName } from '../behavior/function-matching'
import { FlowBudget } from '../flow/flow-budget'
import type { FlowStart, FlowStep } from '../flow/flow-contract'
import { walkFlow } from '../flow/flow-queries'
import { IndexedModules, type FlowNode, type IndexedModule } from '../flow/indexed-modules'
import type { PinnedIndex } from '../flow/pinned-index'
import type { OpenIndex } from '../flow-provider'
import type { IndexedCode } from './indexed-code'
import { haveSameName, testsIn, testsNamed } from './indexed-tests'
import {
  MAPPING_LIMITS,
  type Alternative,
  type Reached,
  type StoredTargets,
  type TargetInput
} from './mapping-contract'

/** As far and as many as `trace_flow` can go, so it finds every step that tool can show. */
const WHOLE_FLOW = { depth: 12, nodes: 400 }

export type TargetRefusal =
  | 'step_not_found'
  | 'step_outside_function'
  | 'place_not_indexed'
  | 'too_many_candidates'
  | 'limit_reached'

/** A step of a flow, by the code it was read from. */
export type StepPlace = {
  node: FlowNode
  /** The call that takes the step. Null for a start, which is all of its function. */
  call: { at: number; to: Reached } | null
}

type Named<Kind extends TargetInput['kind']> = Extract<TargetInput, { kind: Kind }>

/** Reads the flow again, because an ID stands for a step only in the index it came from. */
async function stepOf(
  { start, stepId }: { start: FlowStart; stepId: string },
  { partition, record }: PinnedIndex,
  { store, budget: options }: Pick<OpenIndex, 'store' | 'budget'>
): Promise<{ step: FlowStep; starts: FlowStep[] } | 'step_not_found' | 'limit_reached'> {
  let limited = false
  for (const operation of ['trace_flow', 'change_impact'] as const) {
    const budget = new FlowBudget(options)
    const modules = new IndexedModules(store, partition, budget)
    const { steps } = await walkFlow(operation, { start, ...WHOLE_FLOW }, record, modules, budget)
    const step = steps.find(({ id }) => id === stepId)
    if (step) {
      return { step, starts: steps.filter(({ direction }) => direction === 'start') }
    }
    limited ||= [...budget.limits].some((limit) => limit !== 'index_coverage')
  }
  return limited ? 'limit_reached' : 'step_not_found'
}

function sameRange(a: readonly number[], b: readonly number[]): boolean {
  return a.every((one, at) => one === b[at])
}

function placeOfStep(
  { direction, from, to, citations }: FlowStep,
  code: IndexedCode
): StepPlace | 'step_outside_function' | 'limit_reached' {
  const site = direction === 'start' ? to : from
  const module = site && code.modules.at(site.path)
  const node = module && site ? code.functionAt(module, site.symbol) : null
  if (!node) {
    return code.budget.spent ? 'limit_reached' : 'step_outside_function'
  }
  if (direction === 'start') {
    return { node, call: null }
  }
  const cited = citations.find(({ role }) => role === 'site')
  const calls = code.callsOf(node, false)
  const at = calls.findIndex(({ range }) => cited && sameRange(range, cited.range))
  const call = calls[at]
  if (!call) {
    return 'step_outside_function'
  }
  const reached = call.to.find(
    (one) => 'path' in one && one.path === to?.path && one.symbol === to.symbol
  )
  return { node, call: { at, to: reached ?? call.to[0]! } }
}

/** The code behind one step, for a question about the links there. */
export async function findStep(
  asked: { start: FlowStart; stepId: string },
  found: PinnedIndex,
  open: Pick<OpenIndex, 'store' | 'budget'>,
  code: IndexedCode
): Promise<StepPlace | TargetRefusal> {
  const known = await stepOf(asked, found, open)
  return typeof known === 'string' ? known : placeOfStep(known.step, code)
}

/** A whole function, and every other one it could be mistaken for. */
function functionWithTwins(node: FlowNode, code: IndexedCode): Alternative[] | TargetRefusal {
  const { nodes, limited } = code.twinsOf(node)
  return limited
    ? 'limit_reached'
    : [node, ...nodes].map((one) => ({
        is: 'function',
        at: code.evidenceOf(one, nodes.length > 0),
        ...code.targetsOf(one)
      }))
}

function callWithTwins(
  { node, call }: { node: FlowNode; call: NonNullable<StepPlace['call']> },
  code: IndexedCode
): Alternative[] | TargetRefusal {
  const { nodes, limited } = code.twinsOf(node)
  if (limited) {
    return 'limit_reached'
  }
  const evidence = (one: FlowNode, to: Reached): Alternative => ({
    is: 'call',
    at: code.evidenceOf(one, nodes.length > 0),
    call: call.at,
    to
  })
  const position = code
    .callsOf(node, false)
    [call.at]!.to.findIndex((one) => code.leadsTo(call.to, one))
  return [
    evidence(node, call.to),
    ...nodes.flatMap((one) => {
      // The same code calls in the same order, though what it calls can be something else there.
      const reached = code.callsOf(one, false)[call.at]?.to ?? []
      const to = reached[position] ?? reached[0]
      return to ? [evidence(one, to)] : []
    })
  ]
}

async function stepTargets(
  asked: Named<'step'>,
  found: PinnedIndex,
  open: Pick<OpenIndex, 'store' | 'budget'>,
  code: IndexedCode
): Promise<Alternative[] | TargetRefusal> {
  const known = await stepOf(asked, found, open)
  if (typeof known === 'string') {
    return known
  }
  const place = placeOfStep(known.step, code)
  if (typeof place === 'string') {
    return place
  }
  if (place.call) {
    return callWithTwins({ node: place.node, call: place.call }, code)
  }
  // Every handler of the contract can be the one that answers, whichever of them was picked.
  const answering = 'transport' in asked.start ? known.starts : [known.step]
  const alternatives: Alternative[] = []
  for (const step of answering) {
    const handler = placeOfStep(step, code)
    if (typeof handler === 'string') {
      continue
    }
    const added = functionWithTwins(handler.node, code)
    if (typeof added === 'string') {
      return added
    }
    alternatives.push(...added)
  }
  return alternatives
}

function moduleAt(path: string, code: IndexedCode): IndexedModule | TargetRefusal {
  return code.modules.at(path) ?? (code.has(path) ? 'limit_reached' : 'place_not_indexed')
}

function functionNamed(
  module: IndexedModule,
  symbol: string,
  code: IndexedCode
): FlowNode | TargetRefusal {
  return (
    code.functionAt(module, symbol) ??
    (module.symbol(symbol) === null ? 'place_not_indexed' : 'step_outside_function')
  )
}

function rangeTargets(target: Named<'range'>, code: IndexedCode): Alternative[] | TargetRefusal {
  const module = moduleAt(target.path, code)
  if (typeof module === 'string') {
    return module
  }
  const node =
    'symbol' in target
      ? functionNamed(module, target.symbol, code)
      : (code.functionAround(module, target.lines.start, target.lines.end) ??
        'step_outside_function')
  return typeof node === 'string' ? node : functionWithTwins(node, code)
}

function testTargets(
  { path, ...wanted }: Named<'test'>,
  code: IndexedCode
): Alternative[] | TargetRefusal {
  const module = moduleAt(path, code)
  if (typeof module === 'string') {
    return module
  }
  const tests = testsIn(module)
  const named = testsNamed(tests, wanted)
  if (named.length === 0) {
    return 'place_not_indexed'
  }
  // Two cases of one name can't be told apart later, whichever of them was meant.
  const alike = tests.filter((one) =>
    named.some((other) => one === other || haveSameName(one, other))
  )
  const alternatives: Alternative[] = []
  for (const test of alike) {
    const { nodes, limited } = code.withCode(code.evidenceOf(test.node, false).code)
    if (limited) {
      return 'limit_reached'
    }
    const copies = nodes.filter(
      (node) =>
        pathName(node) !== pathName(test.node) &&
        testsIn(node.module).some(
          (one) => nameOf(one.node) === nameOf(node) && haveSameName(one, test)
        )
    )
    const { suites, title } = test
    alternatives.push({
      is: 'test',
      at: code.evidenceOf(test.node, copies.length > 0),
      suites,
      title
    })
  }
  return alternatives
}

function gapTargets({ near }: Named<'missing'>, code: IndexedCode): Alternative[] | TargetRefusal {
  if (!near) {
    return [{ is: 'nowhere' }]
  }
  const module = moduleAt(near.path, code)
  if (typeof module === 'string') {
    return module
  }
  const node = functionNamed(module, near.symbol, code)
  if (typeof node === 'string') {
    return node
  }
  const found = functionWithTwins(node, code)
  // A gap is near one place, and equal code elsewhere only makes a later move uncertain.
  return typeof found === 'string' ? found : found.slice(0, 1)
}

/** Says where a link points in the same words for as long as the place is the same. */
export function placeKey(one: Alternative): string {
  if (one.is === 'nowhere') {
    return ''
  }
  const place = `${one.at.path}#${one.at.symbol}`
  if (one.is === 'test') {
    // A case keeps its titles when another one is written above it.
    return one.title === null ? place : JSON.stringify([one.at.path, one.suites, one.title])
  }
  return one.is === 'call' ? `${place} ${one.call}` : place
}

/** The evidence without what changes when only something next to it does. */
export function evidenceKey(one: Alternative): unknown {
  if (one.is === 'nowhere') {
    return one.is
  }
  const { content: _content, parts: _parts, ...at } = one.at
  return { ...one, at }
}

/** Turns what a caller points at into evidence that can be checked against any later index. */
export async function resolveTargets(
  targets: readonly TargetInput[],
  found: PinnedIndex,
  open: Pick<OpenIndex, 'store' | 'budget'>,
  code: IndexedCode
): Promise<StoredTargets | TargetRefusal> {
  const places = new Map<string, Alternative>()
  for (const target of targets) {
    const added =
      target.kind === 'step'
        ? await stepTargets(target, found, open, code)
        : target.kind === 'range'
          ? rangeTargets(target, code)
          : target.kind === 'test'
            ? testTargets(target, code)
            : gapTargets(target, code)
    if (typeof added === 'string') {
      return added
    }
    for (const one of added) {
      // Two cases with one name have one key, and both are candidates.
      places.set(one.is === 'nowhere' ? '' : `${one.at.symbol} ${placeKey(one)}`, one)
    }
    await code.budget.breathe()
    if (code.budget.spent) {
      return 'limit_reached'
    }
  }
  if (places.size > MAPPING_LIMITS.alternatives) {
    return 'too_many_candidates'
  }
  // The order of the proposal must not decide which link this is.
  const alternatives = [...places].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, one]) => one)
  const { kind } = targets[0]!
  // The start of a flow is a whole function, so naming it that way must not get past a rejection.
  const isFunction = kind === 'step' && alternatives.every(({ is }) => is === 'function')
  return { kind: isFunction ? 'range' : kind, alternatives }
}
