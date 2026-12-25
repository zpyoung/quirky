import { digestOf } from '../content-digest'
import type { FlowBudget } from './flow-budget'
import type { FlowStep } from './flow-contract'
import type { FlowEdge } from './flow-edge'
import { nodeKey, type FlowNode } from './indexed-modules'

const MAX_BRANCHES = 8
const MAX_EFFECTS = 12
const MAX_CANDIDATES = 8

type Trail = { key: string; up: Trail | null }
/** A place the walk still has to look into, and the step that led there. */
type Visit = {
  edges: () => Iterable<FlowEdge>
  parent: string
  depth: number
  trail: Trail | null
}

/** Where a walk starts. A contract nobody handles has edges but no node. */
export type WalkRoot = { node: FlowNode | null; parent: string; edges: () => Iterable<FlowEdge> }

export type WalkOptions = {
  direction: 'downstream' | 'upstream'
  edges: (node: FlowNode) => Iterable<FlowEdge>
  effects?: (node: FlowNode) => NonNullable<FlowStep['effects']>
  depth: number
  /** Set when the walk is short by design, so that its depth cuts no answer short. */
  brief?: boolean
  /** Steps the whole answer may have once this walk is done. */
  nodes: number
}

function onTrail(trail: Trail | null, key: string): boolean {
  for (let at = trail; at; at = at.up) {
    if (at.key === key) {
      return true
    }
  }
  return false
}

/** At most `limit` of a list, and how many that leaves out. */
function cut<T>(list: readonly T[], limit: number): { kept: T[]; omitted: number | undefined } {
  return {
    kept: list.slice(0, limit),
    omitted: list.length > limit ? list.length - limit : undefined
  }
}

function branchesOf({ call }: FlowEdge) {
  const branches: FlowStep['branches'] = []
  const { guards = [], regions = [] } = call?.module.facts ?? {}
  let at = call ? call.module.facts.calls[call.at]!.region : null
  while (at !== null) {
    const { kind, region, guard, range } = regions[at]!
    const predicate = guard === null ? null : guards[guard]!
    branches.push({ kind, range: predicate?.range ?? range, predicate: predicate?.digest ?? null })
    at = region
  }
  // The innermost branches decide most, so they are the ones to keep.
  const { kept, omitted } = cut(branches, MAX_BRANCHES)
  return {
    branches: kept.toReversed(),
    ...(omitted === undefined ? {} : { branchesOmitted: omitted })
  }
}

/** Collects steps breadth first, so what is nearest to the start survives a limit. */
export class FlowWalk {
  readonly steps: FlowStep[] = []
  unvisited = 0
  private readonly ids = new Set<string>()

  constructor(
    private readonly budget: FlowBudget,
    private readonly generationId: string
  ) {}

  /** Adds one step. Null when the same claim is already part of the answer. */
  add(
    direction: FlowStep['direction'],
    edge: FlowEdge,
    { parent, depth }: { parent: string | null; depth: number },
    stop?: FlowStep['stop']
  ): FlowStep | null {
    const { kind, status, reason, resolver, from, to, target, via, citations, declaration } = edge
    const id = digestOf([
      this.generationId,
      direction,
      kind,
      status,
      reason ?? null,
      resolver,
      from,
      to,
      target ?? null,
      via ?? null,
      citations
    ])
    if (this.ids.has(id)) {
      return null
    }
    this.ids.add(id)
    const candidates = cut(edge.candidates, MAX_CANDIDATES)
    const step: FlowStep = {
      id,
      parent,
      direction,
      depth,
      kind,
      status,
      ...(reason === undefined ? {} : { reason }),
      resolver,
      from,
      to,
      ...(target === undefined ? {} : { target }),
      ...(declaration ? { targetKind: declaration.kind, signature: declaration.signature } : {}),
      ...(via ? { via } : {}),
      citations,
      ...branchesOf(edge),
      ...(candidates.kept.length > 0 ? { candidates: candidates.kept } : {}),
      ...(candidates.omitted === undefined ? {} : { candidatesOmitted: candidates.omitted }),
      ...(stop ? { stop } : {})
    }
    this.steps.push(step)
    return step
  }

  withEffects(step: FlowStep, effects: NonNullable<FlowStep['effects']>): void {
    const { kept, omitted } = cut(effects, MAX_EFFECTS)
    if (kept.length > 0) {
      step.effects = kept
    }
    if (omitted !== undefined) {
      step.effectsOmitted = omitted
    }
  }

  async run(roots: readonly WalkRoot[], options: WalkOptions): Promise<void> {
    const { budget } = this
    const visited = new Set<string>()
    const queue = roots.map(({ node, parent, edges }): Visit => {
      const key = node && nodeKey(node)
      if (key !== null) {
        visited.add(key)
      }
      return { edges, parent, depth: 0, trail: key === null ? null : { key, up: null } }
    })
    for (const [at, visit] of queue.entries()) {
      for (const edge of visit.edges()) {
        await budget.breathe()
        if (budget.spent || this.steps.length >= options.nodes) {
          if (!budget.spent) {
            budget.limits.add('nodes')
          }
          this.unvisited += queue.length - at
          return
        }
        this.follow(edge, visit, options, visited, queue)
      }
    }
  }

  private follow(
    edge: FlowEdge,
    { parent, depth: before, trail }: Visit,
    { direction, depth: limit, brief, effects, edges }: WalkOptions,
    visited: Set<string>,
    queue: Visit[]
  ): void {
    const depth = before + 1
    const { next } = edge
    const key = next && nodeKey(next)
    const stop = !next
      ? edge.stop
      : direction === 'upstream' && next.module.test
        ? 'test'
        : onTrail(trail, key!)
          ? 'cycle'
          : visited.has(key!)
            ? 'seen'
            : depth >= limit
              ? 'depth'
              : undefined
    const step = this.add(direction, edge, { parent, depth }, stop)
    if (!step || !next || stop) {
      if (step && stop === 'depth') {
        this.unvisited += 1
        if (!brief) {
          this.budget.limits.add('depth')
        }
      }
      return
    }
    visited.add(key!)
    if (effects) {
      this.withEffects(step, effects(next))
    }
    queue.push({
      edges: () => edges(next),
      parent: step.id,
      depth,
      trail: { key: key!, up: trail }
    })
  }
}
