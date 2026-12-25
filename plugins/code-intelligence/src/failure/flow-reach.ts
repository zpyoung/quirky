import type { DownstreamEdges } from '../flow/downstream-edges'
import type { FlowBudget } from '../flow/flow-budget'
import type { FlowEdge } from '../flow/flow-edge'
import type { Entry } from '../flow/flow-start'
import { nodeKey, type FlowNode, type IndexedModule } from '../flow/indexed-modules'
import type { UpstreamEdges } from '../flow/upstream-edges'

const MAX_FUNCTIONS = 600

export type CallSite = { module: IndexedModule; at: number }
/** An edge with the call it comes from. */
export type CallEdge = FlowEdge & { call: CallSite }

/** Code that makes an object names the class, not its constructor. */
function calledAs({ module, symbol }: FlowNode): FlowNode {
  const { kind, parent } = symbol === null ? {} : module.facts.symbols[symbol]!
  return kind === 'constructor' && parent != null ? { module, symbol: parent } : { module, symbol }
}

function callKey({ module, at }: CallSite): string {
  return `${module.path} ${at}`
}

function hasCall(edge: FlowEdge): edge is CallEdge {
  return edge.call !== undefined
}

/** Everything a flow can get to from where it starts, and the way back to each caller. */
export class FlowReach {
  /** Dispatch in the flow that no single target was found for. */
  readonly open: CallEdge[] = []
  /** Functions that lead further than the search went. */
  unvisited = 0
  private readonly visited = new Set<string>()
  private readonly made = new Map<string, CallEdge[]>()
  private readonly leading = new Map<string, CallEdge[]>()
  private readonly entries = new Map<string, Entry>()

  constructor(
    private readonly downstream: DownstreamEdges,
    private readonly upstream: UpstreamEdges,
    private readonly budget: FlowBudget
  ) {}

  async follow(entries: readonly Entry[], depth: number): Promise<void> {
    const queue: { node: FlowNode; depth: number }[] = []
    const visit = (node: FlowNode, at: number) => {
      const key = nodeKey(node)
      if (this.visited.has(key)) {
        return
      }
      if (at > depth || this.visited.size >= MAX_FUNCTIONS) {
        this.budget.limits.add(at > depth ? 'depth' : 'nodes')
        this.unvisited += 1
        return
      }
      this.visited.add(key)
      queue.push({ node, depth: at })
    }
    for (const entry of entries) {
      const { next } = entry.edge
      if (next) {
        this.entries.set(nodeKey(calledAs(next)), entry)
        visit(next, 0)
      }
    }
    for (const { node, depth: at } of queue) {
      await this.budget.breathe()
      if (this.budget.spent) {
        this.unvisited += 1
        continue
      }
      for (const edge of this.downstream.from(node)) {
        if (!hasCall(edge)) {
          continue
        }
        this.keep(this.made, callKey(edge.call), edge)
        if (edge.next) {
          this.keep(this.leading, nodeKey(calledAs(edge.next)), edge)
          if (!edge.next.module.test) {
            visit(edge.next, at + 1)
          }
        }
        if (edge.stop !== 'boundary' && (!edge.next || edge.status === 'ambiguous')) {
          this.open.push(edge)
        }
      }
    }
  }

  /** Whether the flow gets to the code a call is in. */
  runs({ module, at }: CallSite): boolean {
    const symbol = module.facts.calls[at]!.owner
    return [{ module, symbol }, calledAs({ module, symbol })].some((node) =>
      this.visited.has(nodeKey(node))
    )
  }

  isEntry(node: FlowNode): boolean {
    return this.entries.has(nodeKey(calledAs(node)))
  }

  /** What a call leads to. Empty when the flow doesn't get to it. */
  edgesOf(call: CallSite): readonly CallEdge[] {
    return this.made.get(callKey(call)) ?? []
  }

  /** The calls in the flow that lead to a function. */
  callers(node: FlowNode): readonly CallEdge[] {
    return this.leading.get(nodeKey(calledAs(node))) ?? []
  }

  /** The calls outside the flow that lead to a function, such as those that start it. */
  outerCallers(node: FlowNode): CallEdge[] {
    const known = new Set(this.callers(node).map(({ call }) => callKey(call)))
    const entry = this.entries.get(nodeKey(calledAs(node)))
    const edges = [...(entry ? entry.upstream() : this.upstream.to(node))]
    return edges
      .filter(hasCall)
      .filter(({ call }) => !call.module.test && !known.has(callKey(call)))
  }

  /** The calls in the flow that send what a contract names. */
  *sending(accepts: (via: NonNullable<FlowEdge['via']>) => boolean): Generator<CallEdge> {
    for (const edges of this.made.values()) {
      const first = edges.find(({ via, kind }) => via && kind !== 'callback' && accepts(via))
      if (first) {
        yield first
      }
    }
  }

  private keep(map: Map<string, CallEdge[]>, key: string, edge: CallEdge): void {
    const known = map.get(key)
    if (known) {
      known.push(edge)
    } else {
      map.set(key, [edge])
    }
  }
}
