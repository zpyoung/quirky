import type { SymbolKind } from '../extraction/module-facts'
import { bridgeName, linkKey } from '../resolution/link-keys'
import type { LinkTarget } from '../resolution/module-links'
import { RESOLVERS, type Citation, type FlowStep } from './flow-contract'
import {
  contractOf,
  declarationOf,
  describe,
  handedOver,
  routeEdge,
  siteAt,
  symbolStatus,
  type FlowEdge
} from './flow-edge'
import type { HandoffRoutes, Route } from './handoff-routes'
import type { FlowNode, IndexedModule, IndexedModules } from './indexed-modules'
import { isPluginRequest, type PluginRoutes } from './plugin-routes'

const FUNCTIONS: ReadonlySet<SymbolKind> = new Set(['function', 'callback', 'method', 'class'])
/** A method name that more files than this declare says nothing about which one is meant. */
export const MAX_NAMESAKES = 6

/** The symbols whose code runs when a node does. Making an object runs its class's constructor. */
export function runningOwners({ module, symbol }: FlowNode): ReadonlySet<number | null> {
  if (symbol === null || module.facts.symbols[symbol]!.kind !== 'class') {
    return new Set([symbol])
  }
  const constructors = module.facts.symbols.flatMap(({ kind, parent }, at) =>
    kind === 'constructor' && parent === symbol ? [at] : []
  )
  return new Set([symbol, ...constructors])
}

/** Code that makes an object names the class, not its constructor. */
export function calledAs({ module, symbol }: FlowNode): FlowNode {
  const found = symbol === null ? undefined : module.facts.symbols[symbol]!
  return { module, symbol: found?.kind === 'constructor' ? (found.parent ?? symbol) : symbol }
}

type Site = { module: IndexedModule; at: number; from: FlowNode; cited: Citation }

/** What a function does next, in the order it is written. */
export class DownstreamEdges {
  /** Calls on values nobody can place and that no declaration shares a name with. */
  dynamicCalls = 0

  constructor(
    private readonly modules: IndexedModules,
    private readonly handoffs: HandoffRoutes,
    private readonly plugins: PluginRoutes
  ) {}

  *from(node: FlowNode): Generator<FlowEdge> {
    const { module } = node
    const owners = runningOwners(node)
    const order = module.facts.calls
      .flatMap((call, at) => (owners.has(call.owner) ? [{ at, sequence: call.sequence }] : []))
      .sort((a, b) => a.sequence - b.sequence)
    for (const { at } of order) {
      const { range, owner } = module.facts.calls[at]!
      const site = {
        module,
        at,
        from: { module, symbol: owner },
        cited: module.cite('site', range)
      }
      yield* this.sent(site)
      yield* this.called(site)
      yield* this.handed(site)
    }
  }

  /** The effects of running a node: what it changes outside itself and which outside code it calls. */
  effects(node: FlowNode): NonNullable<FlowStep['effects']> {
    const { module } = node
    const owners = runningOwners(node)
    const { facts, links } = module
    const nameOf = (at: number) => {
      const target = module.target(at)
      return target.to === 'symbol' ? `${target.path}#${target.symbol}` : describe(target)
    }
    const found = [
      ...facts.effects.flatMap(({ kind, owner, range, sequence }, at) => {
        const target = links.effects[at]!
        const name = target === null ? undefined : nameOf(target)
        return owners.has(owner) && (kind === 'write' || kind === 'delete') && name
          ? [{ kind, name, range, sequence }]
          : []
      }),
      ...facts.calls.flatMap(({ owner, range, sequence }, at) => {
        const target = module.target(links.calls[at]!.target)
        const name = target.to === 'external' || target.to === 'global' ? describe(target) : null
        return owners.has(owner) && name && !this.isBridge(target)
          ? [{ kind: 'outside' as const, name, range, sequence }]
          : []
      })
    ].sort((a, b) => a.sequence - b.sequence)
    const seen = new Set<string>()
    return found.flatMap(({ kind, name, range }) => {
      const repeated = seen.has(`${kind} ${name}`)
      seen.add(`${kind} ${name}`)
      return repeated ? [] : [{ kind, name, range }]
    })
  }

  private isBridge(target: LinkTarget): boolean {
    const name = bridgeName(target)
    return name !== null && this.handoffs.bridge(name).length > 0
  }

  private *sent({ module, at, from, cited }: Site): Generator<FlowEdge> {
    for (const [index, handoff] of module.facts.handoffs.entries()) {
      if (handoff.call !== at || handoff.role !== 'send') {
        continue
      }
      const { transport, certain } = handoff
      const { names, scope } = module.links.handoffs[index]!
      const routes = isPluginRequest(transport)
        ? this.plugins.request(this.plugins.sent({ module, at: index }, transport))
        : transport === 'plugin-job'
          ? this.plugins.job(this.modules.manifestOf(module.path), names, handoff.version)
          : this.handoffs.handlers(transport, names, scope ?? null)
      for (const route of routes) {
        yield routeEdge(this.asCertainAs(certain, route), {
          kind: transport === 'plugin-job' ? 'queued' : 'may_dispatch',
          resolver: RESOLVERS[transport],
          from: siteAt(from),
          via: contractOf(module, handoff, index),
          citations: [cited],
          call: { module, at }
        })
      }
    }
  }

  private asCertainAs(certain: boolean, route: Route): Route {
    return certain || route.status !== 'resolved'
      ? route
      : { ...route, status: 'candidate', reason: 'receiver_not_proven' }
  }

  private *called({ module, at, from, cited }: Site): Generator<FlowEdge> {
    const target = module.target(module.links.calls[at]!.target)
    const edge = {
      resolver: RESOLVERS.symbols,
      from: siteAt(from),
      citations: [cited],
      call: { module, at },
      candidates: []
    }
    const crossing = [...module.facts.handoffs.entries()].filter(([, { call }]) => call === at)
    switch (target.to) {
      case 'symbol': {
        const node = this.modules.node(target)
        // What a sender does inside is the same for every message, and the route is already known.
        const sends = crossing.some(
          ([index, { role }]) => role === 'send' && module.links.handoffs[index]!.names.length > 0
        )
        yield {
          ...edge,
          ...symbolStatus(target),
          to: node && siteAt(node),
          declaration: node ? declarationOf(node) : undefined,
          citations: [cited, ...(node ? node.module.citeSymbol(node.symbol) : [])],
          ...(sends ? { next: null, stop: 'boundary' as const } : { next: node })
        }
        return
      }
      case 'ambiguous':
        yield* this.oneOf(target, edge)
        return
      case 'global': {
        const name = bridgeName(target)
        for (const route of name === null ? [] : this.handoffs.bridge(name)) {
          yield routeEdge(route, {
            ...edge,
            kind: 'may_dispatch',
            resolver: RESOLVERS['preload-bridge'],
            via: { transport: 'preload-bridge', name }
          })
        }
        return
      }
      case 'dynamic':
        // The way it is written already says what such a call is for.
        if (crossing.length === 0) {
          yield* this.namesakes(target, edge)
        }
        return
      case 'unresolved':
        yield {
          ...edge,
          kind: 'call',
          status: 'unresolved',
          reason: target.reason,
          target: describe(target),
          to: null,
          next: null
        }
        break
      case 'external':
      case 'module':
      case 'file':
        break
    }
  }

  private *oneOf(
    { candidates, complete }: Extract<LinkTarget, { to: 'ambiguous' }>,
    edge: Pick<FlowEdge, 'resolver' | 'from' | 'citations' | 'call' | 'candidates'>
  ): Generator<FlowEdge> {
    for (const candidate of candidates) {
      const node = this.modules.node(candidate)
      yield {
        ...edge,
        kind: 'may_dispatch',
        status: 'ambiguous',
        reason: complete ? 'several_targets' : 'incomplete_candidates',
        to: node && siteAt(node),
        declaration: node ? declarationOf(node) : undefined,
        citations: [...edge.citations, ...(node ? node.module.citeSymbol(node.symbol) : [])],
        next: node
      }
    }
  }

  /** A call on a value nobody can place. Only a rare method name is worth a list of candidates. */
  private *namesakes(
    target: Extract<LinkTarget, { to: 'dynamic' }>,
    edge: Pick<FlowEdge, 'resolver' | 'from' | 'citations' | 'call' | 'candidates'>
  ): Generator<FlowEdge> {
    const member = target.members.at(-1)
    const key = member === undefined ? null : linkKey.member(member)
    const count = key === null ? 0 : this.modules.count(key, MAX_NAMESAKES + 1)
    const candidates =
      key === null || count === 0 || count > MAX_NAMESAKES
        ? []
        : this.modules
            .with(key)
            .flatMap((module) =>
              module.test
                ? []
                : module.facts.symbols
                    .filter((one) => one.member === member && FUNCTIONS.has(one.kind))
                    .map(({ name }) => ({ path: module.path, symbol: name }))
            )
    if (candidates.length === 0) {
      this.dynamicCalls += 1
      return
    }
    yield {
      ...edge,
      kind: 'may_dispatch',
      status: 'dynamic',
      reason: target.reason,
      target: describe(target),
      to: null,
      candidates,
      next: null
    }
  }

  /** The functions a call hands over, written in place or passed by name. */
  private *handed({ module, at, from, cited }: Site): Generator<FlowEdge> {
    const { callbacks } = module.facts.calls[at]!
    const { target, passes } = module.links.calls[at]!
    const handler = module.facts.handoffs.findIndex(
      ({ call, role }) => call === at && role === 'handle'
    )
    const registers = handler === -1 ? undefined : module.facts.handoffs[handler]!
    const common = {
      kind: handedOver(module.target(target)),
      resolver: registers ? RESOLVERS[registers.transport] : RESOLVERS.symbols,
      from: siteAt(from),
      via: registers && contractOf(module, registers, handler),
      call: { module, at },
      candidates: []
    }
    for (const symbol of callbacks) {
      const node = { module, symbol }
      yield {
        ...common,
        status: 'resolved',
        to: siteAt(node),
        declaration: declarationOf(node),
        citations: [cited, ...module.citeSymbol(symbol)],
        next: node
      }
    }
    for (const pass of passes) {
      const passed = module.target(pass)
      const node =
        passed.to === 'symbol' && FUNCTIONS.has(passed.kind) ? this.modules.node(passed) : null
      if (passed.to === 'symbol' && node) {
        const { status, reason } = symbolStatus(passed)
        yield {
          ...common,
          status,
          reason,
          to: siteAt(node),
          declaration: declarationOf(node),
          citations: [cited, ...node.module.citeSymbol(node.symbol)],
          next: node
        }
      }
    }
  }
}
