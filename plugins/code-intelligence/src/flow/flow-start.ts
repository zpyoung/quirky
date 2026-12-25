import type { PluginDeclaration } from '../extraction/module-facts'
import { RESOLVERS, type Contract, type FlowInput, type FlowStart } from './flow-contract'
import { declarationOf, routeEdge, siteAt, type FlowEdge } from './flow-edge'
import { deadEnd, withoutTests, type HandoffRoutes, type Route } from './handoff-routes'
import type { FlowNode, IndexedModules } from './indexed-modules'
import { citeDeclaration, isPluginRequest, type PluginRoutes } from './plugin-routes'
import type { UpstreamEdges } from './upstream-edges'

/** How a provider's manifest lists what can be asked of it. A command is found by its own ID. */
const DECLARED_AS: ReadonlyMap<string, PluginDeclaration['kind']> = new Map([
  ['plugin-request', 'provides'],
  ['plugin-export', 'export'],
  ['plugin-job', 'job']
])

type ContractStart = Extract<FlowStart, { transport: string }>

/** One place a question starts from, and what leads there directly. */
export type Entry = { edge: FlowEdge; upstream: () => Iterable<FlowEdge> }

export type StartParts = {
  modules: IndexedModules
  handoffs: HandoffRoutes
  plugins: PluginRoutes
  upstream: UpstreamEdges
}

function* chained(...parts: Iterable<FlowEdge>[]): Generator<FlowEdge> {
  for (const part of parts) {
    yield* part
  }
}

export function entryAt(node: FlowNode, upstream: UpstreamEdges): Entry {
  return {
    edge: {
      kind: 'entry',
      status: 'resolved',
      resolver: RESOLVERS.symbols,
      from: null,
      to: siteAt(node),
      declaration: declarationOf(node),
      citations: node.module.citeSymbol(node.symbol),
      candidates: [],
      next: node
    },
    upstream: () => upstream.to(node)
  }
}

function symbolEntries(
  { path, symbol }: Extract<FlowStart, { path: string }>,
  { modules, upstream }: StartParts
): Entry[] {
  const module = modules.at(path)
  if (!module) {
    return []
  }
  const own = symbol === undefined ? null : module.symbol(symbol)
  const starts: FlowNode[] =
    symbol === undefined
      ? module.links.exports.flatMap((at) => {
          const target = module.target(at)
          return target.to === 'symbol' ? (modules.node(target) ?? []) : []
        })
      : own === null
        ? []
        : [{ module, symbol: own }]
  return starts.map((node) => entryAt(node, upstream))
}

function routesOf(start: ContractStart, { handoffs, plugins }: StartParts): Route[] {
  const { transport, name, version, consumer, provider = '' } = start
  if (isPluginRequest(transport)) {
    const [manifest = null] = consumer === undefined ? [] : plugins.manifestsOf(consumer)
    return plugins.request({
      transport,
      names: [name],
      providers: [provider],
      version,
      ...(consumer === undefined ? {} : { consumer: { key: consumer, manifest } })
    })
  }
  if (transport === 'plugin-command' || transport === 'plugin-job') {
    const manifests = plugins.manifestsOf(provider)
    return manifests.length === 0
      ? [deadEnd('unresolved', 'provider_absent')]
      : manifests.flatMap((manifest) =>
          transport === 'plugin-job'
            ? plugins.job(manifest, [name], version)
            : plugins.command(
                manifest,
                name,
                plugins
                  .declared(manifest)
                  .filter(({ declaration }) => declaration.handler === name)
                  .map(citeDeclaration)
              )
        )
  }
  if (transport === 'preload-bridge') {
    const routes = handoffs.bridge(name)
    return routes.length > 0 ? routes : [deadEnd('unresolved', 'handler_not_found')]
  }
  if (transport === 'event') {
    const listeners = handoffs.endpoints('event', 'handle', [name])
    // The question names no emitter, so nothing says that these listen to the same one.
    return listeners.length > 0
      ? handoffs
          .registered(withoutTests(listeners), true)
          .map((route) =>
            route.status === 'resolved'
              ? { ...route, status: 'candidate', reason: 'receiver_unknown' }
              : route
          )
      : [deadEnd('unresolved', 'handler_not_found')]
  }
  return handoffs.handlers(transport, [name])
}

function sendersOf(start: ContractStart, parts: StartParts): Iterable<FlowEdge> {
  const { transport, name, version, provider = '' } = start
  const { handoffs, plugins, upstream } = parts
  const [route] = routesOf(start, parts)
  const node = route?.node ?? null
  if (!transport.startsWith('plugin-')) {
    const handlers = handoffs
      .endpoints(transport, 'handle', [name])
      .map(({ module, at }) => module.links.handoffs[at]!)
    const names = [...new Set([name, ...handlers.flatMap((one) => one.names)])]
    const scopes = new Set(handlers.map((one) => one.scope))
    const [scope] = scopes.size === 1 ? scopes : []
    return upstream.senders(transport, names, node, scope)
  }
  const kind = DECLARED_AS.get(transport)
  return chained(
    ...plugins.manifestsOf(provider).flatMap((manifest) =>
      plugins
        .declared(manifest)
        .filter(({ declaration }) =>
          kind === undefined
            ? declaration.handler === name
            : declaration.kind === kind &&
              declaration.name === name &&
              (version === undefined || declaration.version === version)
        )
        .map((declared) => upstream.declared(declared, node))
    )
  )
}

function* callersOnly(edges: Iterable<FlowEdge>): Generator<FlowEdge> {
  for (const edge of edges) {
    // Handlers can answer several contracts, and only the one asked about counts here.
    if (!edge.via) {
      yield edge
    }
  }
}

function contractEntries(start: ContractStart, parts: StartParts): Entry[] {
  const { transport, name, provider, version } = start
  const via: Contract = {
    transport,
    name,
    ...(provider === undefined ? {} : { provider }),
    ...(version === undefined ? {} : { version })
  }
  return routesOf(start, parts).map((route, at) => {
    const { node } = route
    return {
      edge: routeEdge(route, { kind: 'entry', resolver: RESOLVERS[transport], from: null, via }),
      upstream: () =>
        chained(
          at === 0 ? sendersOf(start, parts) : [],
          node ? callersOnly(parts.upstream.to(node)) : []
        )
    }
  })
}

export function entriesOf(start: FlowInput['start'], parts: StartParts): Entry[] {
  return 'transport' in start ? contractEntries(start, parts) : symbolEntries(start, parts)
}
