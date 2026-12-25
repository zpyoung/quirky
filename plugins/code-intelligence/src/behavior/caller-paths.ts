import { digestOf } from '../content-digest'
import type { FlowBudget } from '../flow/flow-budget'
import type { FlowStep } from '../flow/flow-contract'
import { entryAt } from '../flow/flow-start'
import { FlowWalk } from '../flow/flow-walk'
import { HandoffRoutes } from '../flow/handoff-routes'
import { nodeKey, type FlowNode, type IndexedModules } from '../flow/indexed-modules'
import { PluginRoutes } from '../flow/plugin-routes'
import { UpstreamEdges } from '../flow/upstream-edges'
import type { BehaviorChange, ObservedSide } from './behavior-contract'

/** Steps one function may add to the answer's work. The nearest callers come first. */
const MAX_STEPS = 60
const MAX_TRIGGERS = 3
const MAX_TESTS = 8

export type Callers = {
  triggers: BehaviorChange['triggers']
  /** The way from the first trigger, without the function itself. */
  path: ObservedSide['path']
  tests: BehaviorChange['tests']
  testsOmitted: number
  /** Whether callers further away, or all of them, were left out. */
  cut: boolean
}

const RANK = { resolved: 0, candidate: 1, ambiguous: 2, dynamic: 3, unresolved: 4 } as const

/** Follows who can start a changed function, back to a message, a manifest or a function nobody calls. */
export class CallerPaths {
  private readonly known = new Map<string, Callers>()
  private readonly upstream: UpstreamEdges

  constructor(
    modules: IndexedModules,
    private readonly budget: FlowBudget,
    private readonly generationId: string,
    private readonly depth: number
  ) {
    const handoffs = new HandoffRoutes(modules)
    this.upstream = new UpstreamEdges(modules, handoffs, new PluginRoutes(modules, handoffs))
  }

  async of(node: FlowNode): Promise<Callers> {
    const key = nodeKey(node)
    const known = this.known.get(key)
    if (known) {
      return known
    }
    const callers = await this.follow(node)
    this.known.set(key, callers)
    return callers
  }

  private async follow(node: FlowNode): Promise<Callers> {
    const { edge, upstream } = entryAt(node, this.upstream)
    const walk = new FlowWalk(this.budget, this.generationId)
    const start = this.budget.spent ? null : walk.add('start', edge, { parent: null, depth: 0 })
    if (!start) {
      return { triggers: [], path: [], tests: [], testsOmitted: 0, cut: true }
    }
    const { limits } = this.budget
    const full = limits.has('nodes')
    await walk.run([{ node, parent: start.id, edges: upstream }], {
      direction: 'upstream',
      edges: (caller) => this.upstream.to(caller),
      depth: this.depth,
      brief: true,
      nodes: MAX_STEPS
    })
    // How far one walk goes is its own limit, which the change names, and none of the answer's.
    if (!full) {
      limits.delete('nodes')
    }
    return { ...this.summary(walk.steps), cut: walk.unvisited > 0 }
  }

  private summary(steps: readonly FlowStep[]): Omit<Callers, 'cut'> {
    const byId = new Map(steps.map((step) => [step.id, step]))
    const upstream = steps.filter(({ direction, from }) => direction === 'upstream' && from)
    // A test that calls a function starts it for that test only, so the function stays an end.
    const callers = upstream.filter(({ from, kind }) => !from!.test && kind !== 'reference')
    const parents = new Set(callers.map(({ parent }) => parent))
    const ends = callers
      .filter(({ id, via }) => via !== undefined || !parents.has(id))
      .sort((a, b) => RANK[a.status] - RANK[b.status] || Number(!a.via) - Number(!b.via))
    const [first] = ends
    const unique = new Map(
      ends.map((step) => [digestOf([step.from!.path, step.from!.symbol, step.via ?? null]), step])
    )
    const path: ObservedSide['path'] = []
    let at: FlowStep | undefined = first
    while (at?.from) {
      path.push({ ...at.from, kind: at.kind, status: at.status })
      at = byId.get(at.parent ?? '')
    }
    const tests = new Map(
      upstream
        .filter(({ from }) => from!.test)
        .map(({ from }) => {
          const { path: file, symbol } = from!
          const id = digestOf([file, symbol])
          return [id, { id, path: file, symbol }]
        })
    )
    return {
      triggers: [...unique.values()].slice(0, MAX_TRIGGERS).map(({ from, status, via }) => ({
        ...from!,
        status,
        ...(via ? { via: { transport: via.transport, name: via.name } } : {})
      })),
      path,
      tests: [...tests.values()].slice(0, MAX_TESTS),
      testsOmitted: Math.max(0, tests.size - MAX_TESTS)
    }
  }
}
