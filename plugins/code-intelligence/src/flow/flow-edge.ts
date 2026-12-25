import type { Declaration, HandoffFact } from '../extraction/module-facts'
import type { LinkTarget } from '../resolution/module-links'
import type { Citation, Contract, FlowSite, FlowStep, StepStatus } from './flow-contract'
import type { Candidate, Route } from './handoff-routes'
import type { FlowNode, IndexedModule } from './indexed-modules'

/** One claim about the code, before the walk decides where it goes in the answer. */
export type FlowEdge = {
  kind: FlowStep['kind']
  status: StepStatus
  reason?: string
  resolver: string
  from: FlowSite | null
  to: FlowSite | null
  target?: string
  via?: Contract
  citations: Citation[]
  /** The call the edge comes from, for its branches. */
  call?: { module: IndexedModule; at: number }
  /** The function the edge leads to, for its kind and signature. */
  declaration?: Declaration
  candidates: Candidate[]
  /** Where the walk goes on. */
  next: FlowNode | null
  stop?: FlowStep['stop']
}

const QUEUES: ReadonlySet<string> = new Set([
  'setTimeout',
  'setInterval',
  'setImmediate',
  'queueMicrotask',
  'requestAnimationFrame',
  'requestIdleCallback'
])

export function siteAt({ module, symbol }: FlowNode): FlowSite {
  return module.site(symbol)
}

export function declarationOf({ module, symbol }: FlowNode): Declaration | undefined {
  return symbol === null ? undefined : module.facts.symbols[symbol]
}

/** A function given to a timer or a job runs later. One given to anything else may run or not. */
export function handedOver(callee: LinkTarget): 'queued' | 'callback' {
  const name =
    callee.to === 'global' || callee.to === 'external' ? callee.members.at(-1) : undefined
  return name !== undefined && QUEUES.has(name) ? 'queued' : 'callback'
}

/** What the certainty of a link says about a call. */
export function symbolStatus(target: Extract<LinkTarget, { to: 'symbol' }>): {
  kind: 'call' | 'may_dispatch'
  status: StepStatus
  reason?: string
} {
  return target.certainty === 'exact'
    ? { kind: 'call', status: 'resolved' }
    : { kind: 'may_dispatch', status: 'candidate', reason: target.certainty }
}

export function contractOf(module: IndexedModule, handoff: HandoffFact, at: number): Contract {
  const { names, providers } = module.links.handoffs[at]!
  const { transport, version } = handoff
  const [provider] = providers ?? []
  return {
    transport,
    name: names[0] ?? null,
    ...(provider === undefined ? {} : { provider }),
    ...(version === undefined ? {} : { version })
  }
}

export function routeEdge(
  route: Route,
  edge: Pick<FlowEdge, 'kind' | 'resolver' | 'from'> & Partial<FlowEdge>
): FlowEdge {
  const { status, reason, node, citations, candidates } = route
  return {
    ...edge,
    status,
    reason,
    to: node && siteAt(node),
    declaration: node ? declarationOf(node) : undefined,
    citations: [...(edge.citations ?? []), ...citations],
    candidates,
    next: node
  }
}

export function describe(target: LinkTarget): string | undefined {
  switch (target.to) {
    case 'global':
    case 'dynamic':
    case 'unresolved':
      return target.members.join('.') || undefined
    case 'external':
      return [target.specifier, ...target.members].join('.')
    default:
      return undefined
  }
}
