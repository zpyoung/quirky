import { fitsPattern } from '../extraction/contract-name'
import type { HandoffFact, HandoffTransport } from '../extraction/module-facts'
import { digestKey } from '../resolution/handoff-linking'
import { linkKey } from '../resolution/link-keys'
import type { Citation, StepStatus } from './flow-contract'
import type { FlowNode, IndexedModule, IndexedModules } from './indexed-modules'

/** One place that sends or registers. */
export type Endpoint = { module: IndexedModule; at: number }
export type Candidate = { path: string; symbol: string | null }

/** One way a handoff can go. Without a node, `reason` says what the index doesn't know. */
export type Route = {
  status: StepStatus
  reason?: string
  node: FlowNode | null
  citations: Citation[]
  candidates: Candidate[]
}

/** Every listener runs, so several of them are no doubt about where the message goes. */
const FANS_OUT: ReadonlySet<HandoffTransport> = new Set(['event', 'electron-push'])

export function handoffOf({ module, at }: Endpoint): HandoffFact {
  return module.facts.handoffs[at]!
}

export function siteOf(endpoint: Endpoint): Citation {
  const { module } = endpoint
  return module.cite('site', module.facts.calls[handoffOf(endpoint).call]!.range)
}

export function candidateOf(endpoint: Endpoint): Candidate {
  const { module } = endpoint
  const { owner } = module.facts.calls[handoffOf(endpoint).call]!
  return { path: module.path, symbol: owner === null ? null : module.facts.symbols[owner]!.name }
}

export function deadEnd(
  status: StepStatus,
  reason: string,
  citations: Citation[] = [],
  candidates: Candidate[] = []
): Route {
  return { status, reason, node: null, citations, candidates }
}

/** Code outside tests when there is any, since a test's own handler answers only that test. */
export function withoutTests(endpoints: readonly Endpoint[]): Endpoint[] {
  const production = endpoints.filter(({ module }) => !module.test)
  return production.length > 0 ? production : [...endpoints]
}

/** Matches what one side of a process or listener boundary sends with what the other registers. */
export class HandoffRoutes {
  constructor(private readonly modules: IndexedModules) {}

  /** The places that use one of these names in one role. */
  endpoints(
    transport: HandoffTransport,
    role: HandoffFact['role'],
    names: readonly string[]
  ): Endpoint[] {
    const key = role === 'send' ? linkKey.sends : linkKey.handles
    const wanted = new Set(names.flatMap((name) => [name, digestKey(name)]))
    const modules = new Set([...wanted].flatMap((name) => this.modules.with(key(transport, name))))
    return [...modules].flatMap((module) =>
      module.facts.handoffs.flatMap((handoff, at) =>
        handoff.transport === transport &&
        handoff.role === role &&
        module.links.handoffs[at]!.names.some((name) => wanted.has(name))
          ? [{ module, at }]
          : []
      )
    )
  }

  /** The places that register or send under a name only running the code can tell. */
  open(transport: HandoffTransport, role: HandoffFact['role']): Endpoint[] {
    const key = role === 'send' ? linkKey.openSends : linkKey.openHandles
    return this.modules
      .with(key(transport))
      .flatMap((module) =>
        module.facts.handoffs.flatMap((handoff, at) =>
          handoff.transport === transport &&
          handoff.role === role &&
          module.links.handoffs[at]!.names.length === 0
            ? [{ module, at }]
            : []
        )
      )
  }

  /** The places that send a template one of these names can come out of. */
  patternSends(transport: HandoffTransport, names: readonly string[]): Endpoint[] {
    return this.modules
      .with(linkKey.sendPatterns(transport))
      .flatMap((module) =>
        module.facts.handoffs.flatMap(({ transport: own, role, name }, at) =>
          own === transport &&
          role === 'send' &&
          name.to === 'pattern' &&
          names.some((one) => fitsPattern(one, name.parts))
            ? [{ module, at }]
            : []
        )
      )
  }

  /** Where a process or listener boundary leads for these names. */
  handlers(
    transport: HandoffTransport,
    names: readonly string[],
    scope: string | null = null
  ): Route[] {
    if (names.length === 0) {
      return [deadEnd('dynamic', 'dynamic_name')]
    }
    const found = this.endpoints(transport, 'handle', names)
    if (transport !== 'event') {
      return found.length > 0
        ? this.registered(withoutTests(found), FANS_OUT.has(transport))
        : this.computed(names, this.open(transport, 'handle'), 'handler_not_found')
    }
    const same = found.filter(
      ({ module, at }) => scope !== null && module.links.handoffs[at]!.scope === scope
    )
    // Two emitters can share an event name, so a listener on another value proves nothing.
    return same.length > 0
      ? this.registered(withoutTests(same), true)
      : [
          found.length > 0
            ? deadEnd('dynamic', 'receiver_unknown', [], withoutTests(found).map(candidateOf))
            : deadEnd('unresolved', 'handler_not_found')
        ]
  }

  /** Where `window.<name>()` leads. An empty list means that no preload script gives out `name`. */
  bridge(name: string): Route[] {
    const [root = name] = name.split('.')
    const routes = this.exposures(name).map(({ endpoint, target }): Route => {
      const { module } = endpoint
      const node = target.to === 'symbol' ? this.modules.node(target) : null
      const registration: Citation = { ...siteOf(endpoint), role: 'registration' }
      return node
        ? {
            status: 'resolved',
            node,
            citations: [registration, ...node.module.citeSymbol(node.symbol)],
            candidates: []
          }
        : deadEnd('dynamic', 'handler_unknown', [registration, ...module.citeSymbol(null)])
    })
    if (routes.length > 0) {
      return this.doubtful(routes)
    }
    const known = this.endpoints('preload-bridge', 'handle', [root])
    return known.length > 0
      ? [
          deadEnd(
            'unresolved',
            'member_not_found',
            known.map((one): Citation => ({ ...siteOf(one), role: 'registration' })).slice(0, 4)
          )
        ]
      : []
  }

  exposures(name: string) {
    return this.modules
      .with(linkKey.handles('preload-bridge', name))
      .flatMap((module) =>
        module.links.handoffs.flatMap(({ exposes = [] }, at) =>
          exposes
            .filter((one) => one.name === name)
            .map((one) => ({ endpoint: { module, at }, target: module.target(one.target) }))
        )
      )
  }

  /** The functions behind registrations. More than one is a doubt unless all of them run. */
  registered(endpoints: readonly Endpoint[], all: boolean, declared: Citation[] = []): Route[] {
    const routes = endpoints.map((endpoint): Route => {
      const { module, at } = endpoint
      const { handler } = module.links.handoffs[at]!
      const target = handler === undefined ? null : module.target(handler)
      const node = target?.to === 'symbol' ? this.modules.node(target) : null
      const citations: Citation[] = [
        ...declared,
        { ...siteOf(endpoint), role: 'registration' },
        ...(node ? node.module.citeSymbol(node.symbol) : [])
      ]
      if (!node) {
        return deadEnd('dynamic', 'handler_unknown', citations)
      }
      const certain = handoffOf(endpoint).certain && target?.to === 'symbol'
      return certain && target.certainty === 'exact'
        ? { status: 'resolved', node, citations, candidates: [] }
        : {
            status: 'candidate',
            reason: certain ? 'replaceable_handler' : 'receiver_not_proven',
            node,
            citations,
            candidates: []
          }
    })
    return all ? routes : this.doubtful(routes)
  }

  /** What registrations with computed names say: a template that fits, or that anything can be there. */
  computed(
    names: readonly string[],
    open: readonly Endpoint[],
    absent: string,
    declared: Citation[] = []
  ): Route[] {
    const usable = open.filter(({ module }) => !module.test)
    const fitting = usable.filter((endpoint) => {
      const { name } = handoffOf(endpoint)
      return name.to === 'pattern' && names.some((one) => fitsPattern(one, name.parts))
    })
    if (fitting.length > 0) {
      return this.registered(fitting, false, declared).map((route) =>
        route.status === 'resolved'
          ? { ...route, status: 'candidate', reason: 'computed_name' }
          : route.status === 'ambiguous'
            ? { ...route, reason: 'computed_name' }
            : route
      )
    }
    const dynamic = usable.filter((endpoint) => handoffOf(endpoint).name.to !== 'pattern')
    return [
      dynamic.length > 0
        ? deadEnd('unresolved', 'dynamic_registration', declared, dynamic.map(candidateOf))
        : deadEnd('unresolved', absent, declared)
    ]
  }

  private doubtful(routes: Route[]): Route[] {
    return routes.length > 1
      ? routes.map((route) => ({ ...route, status: 'ambiguous', reason: 'multiple_handlers' }))
      : routes
  }
}
