import { fitsPattern } from '../extraction/contract-name'
import { isNamed } from '../resolution/handoff-linking'
import { bridgeName, linkKey } from '../resolution/link-keys'
import type { HandoffTransport } from '../extraction/module-facts'
import type { LinkTarget } from '../resolution/module-links'
import { RESOLVERS } from './flow-contract'
import { calledAs, MAX_NAMESAKES } from './downstream-edges'
import {
  contractOf,
  declarationOf,
  describe,
  handedOver,
  siteAt,
  symbolStatus,
  type FlowEdge
} from './flow-edge'
import {
  handoffOf,
  siteOf,
  type Candidate,
  type Endpoint,
  type HandoffRoutes
} from './handoff-routes'
import { nodeKey, type FlowNode, type IndexedModule, type IndexedModules } from './indexed-modules'
import { citeDeclaration, isPluginRequest, type Declared, type PluginRoutes } from './plugin-routes'

/** Whether a target names a node, and whether it is only one of several candidates. */
function names(target: LinkTarget, { module, symbol }: FlowNode): 'yes' | 'maybe' | null {
  const name = symbol === null ? null : module.facts.symbols[symbol]!.name
  if (target.to === 'symbol') {
    return target.path === module.path && target.symbol === name ? 'yes' : null
  }
  return target.to === 'ambiguous' &&
    target.candidates.some((one) => one.path === module.path && one.symbol === name)
    ? 'maybe'
    : null
}

/** The other targets a name may have, so an unproven caller says what else it may call. */
function alternatives(target: LinkTarget | undefined, { module, symbol }: FlowNode): Candidate[] {
  const name = symbol === null ? null : module.facts.symbols[symbol]!.name
  return target?.to === 'ambiguous'
    ? target.candidates.filter((one) => one.path !== module.path || one.symbol !== name)
    : []
}

/** What can lead to a function: its callers, and whoever sends what it handles. */
export class UpstreamEdges {
  constructor(
    private readonly modules: IndexedModules,
    private readonly handoffs: HandoffRoutes,
    private readonly plugins: PluginRoutes
  ) {}

  *to(found: FlowNode): Generator<FlowEdge> {
    const node = calledAs(found)
    const { module, symbol } = node
    if (symbol === null) {
      return
    }
    const { name, member } = module.facts.symbols[symbol]!
    yield* this.calls(module, node)
    yield* this.registrations(module, node)
    for (const user of this.modules.each(linkKey.uses(module.path, name))) {
      if (user === module) {
        continue
      }
      const direct = [...this.calls(user, node)]
      yield* direct
      const bridged = [...this.registrations(user, node)]
      yield* bridged
      if (direct.length + bridged.length === 0) {
        yield* this.imports(user, node)
      }
    }
    if (member !== undefined) {
      yield* this.namesakes(node, member)
    }
  }

  /** Who sends a message under one of these names. Asked for a handler, and for a contract alone. */
  *senders(
    transport: HandoffTransport,
    names: readonly string[],
    handler: FlowNode | null,
    scope?: string | null
  ): Generator<FlowEdge> {
    if (transport === 'preload-bridge') {
      for (const name of names) {
        yield* this.bridgeCalls(name, handler)
      }
      return
    }
    const endpoints = this.handoffs.endpoints(transport, 'send', names)
    for (const endpoint of endpoints) {
      const same =
        transport !== 'event' ||
        (scope != null && endpoint.module.links.handoffs[endpoint.at]!.scope === scope)
      yield this.sender(
        endpoint,
        handler,
        !same
          ? { status: 'dynamic', reason: 'receiver_unknown' }
          : handoffOf(endpoint).certain
            ? { status: 'resolved' }
            : { status: 'candidate', reason: 'receiver_not_proven' }
      )
    }
    for (const endpoint of this.handoffs.patternSends(transport, names)) {
      yield this.sender(endpoint, handler, { status: 'candidate', reason: 'computed_name' })
    }
  }

  /** What a manifest says can start one of its commands, and who sends the requests it declares. */
  *declared({ manifest, declaration }: Declared, handler: FlowNode | null): Generator<FlowEdge> {
    const { kind, name, version, handler: command } = declaration
    const from = manifest.site(null)
    const citations = [citeDeclaration({ manifest, declaration })]
    if (kind === 'provides' || kind === 'export') {
      const transport = kind === 'provides' ? 'plugin-request' : 'plugin-export'
      const provider = manifest.facts.plugin!.key
      for (const { endpoint, route } of this.plugins.senders(transport, {
        manifest,
        declaration
      })) {
        const { reason } = route
        // The provider still gets the request when only its handler is in doubt.
        const reaches = reason === 'multiple_handlers' || reason === 'computed_name'
        const status = reaches && route.status === 'ambiguous' ? 'candidate' : route.status
        const edge = this.sender(endpoint, handler, { status, reason })
        yield {
          ...edge,
          via: { ...edge.via!, name, provider },
          citations: [...edge.citations, ...citations],
          candidates: route.node ? [] : route.candidates
        }
      }
      return
    }
    yield {
      kind: kind === 'job' ? 'queued' : 'declaration',
      status: 'resolved',
      reason: `declared_${kind}`,
      resolver: RESOLVERS['plugin-command'],
      from,
      to: handler && siteAt(handler),
      target: name,
      via: {
        ...(kind === 'job'
          ? { transport: 'plugin-job', name }
          : { transport: 'plugin-command', name: command ?? name }),
        provider: manifest.facts.plugin!.key,
        version
      },
      citations,
      candidates: [],
      next: null
    }
    if (kind === 'job') {
      const own = this.handoffs
        .endpoints('plugin-job', 'send', [name])
        .filter(({ module }) => this.modules.manifestOf(module.path) === manifest)
      for (const endpoint of own) {
        yield { ...this.sender(endpoint, handler, { status: 'resolved' }), kind: 'queued' }
      }
    }
  }

  private sender(
    endpoint: Endpoint,
    handler: FlowNode | null,
    { status, reason }: Pick<FlowEdge, 'status' | 'reason'>
  ): FlowEdge {
    const { module, at } = endpoint
    const handoff = handoffOf(endpoint)
    const from = { module, symbol: module.facts.calls[handoff.call]!.owner }
    // A sender that is itself unproven says nothing about who called it.
    const proven = status === 'resolved' || status === 'candidate'
    return {
      kind: 'may_dispatch',
      status,
      reason,
      resolver: RESOLVERS[handoff.transport],
      from: siteAt(from),
      to: handler && siteAt(handler),
      via: contractOf(module, handoff, at),
      citations: [siteOf(endpoint)],
      call: { module, at: handoff.call },
      candidates: [],
      next: proven ? from : null,
      ...(proven ? {} : { stop: 'unproven' })
    }
  }

  private *bridgeCalls(name: string, handler: FlowNode | null): Generator<FlowEdge> {
    for (const module of this.modules.with(linkKey.sends('preload-bridge', name))) {
      for (const [at, { target }] of module.links.calls.entries()) {
        if (bridgeName(module.target(target)) !== name) {
          continue
        }
        const { range, owner } = module.facts.calls[at]!
        const from = { module, symbol: owner }
        yield {
          kind: 'may_dispatch',
          status: 'resolved',
          resolver: RESOLVERS['preload-bridge'],
          from: siteAt(from),
          to: handler && siteAt(handler),
          via: { transport: 'preload-bridge', name },
          citations: [module.cite('site', range)],
          call: { module, at },
          candidates: [],
          next: from
        }
      }
    }
  }

  private *calls(user: IndexedModule, node: FlowNode): Generator<FlowEdge> {
    for (const [at, { target, passes }] of user.links.calls.entries()) {
      const { owner, range, callbacks } = user.facts.calls[at]!
      const callee = user.target(target)
      const called = names(callee, node)
      const passed = passes.map((pass) => user.target(pass)).find((one) => names(one, node))
      const inline = user === node.module && node.symbol !== null && callbacks.includes(node.symbol)
      if (!called && !passed && !inline) {
        continue
      }
      const from = { module: user, symbol: owner }
      const edge = {
        resolver: RESOLVERS.symbols,
        from: siteAt(from),
        to: siteAt(node),
        declaration: declarationOf(node),
        citations: [user.cite('site', range)],
        call: { module: user, at },
        candidates: [],
        next: from
      }
      if (called) {
        yield {
          ...edge,
          candidates: alternatives(callee, node),
          ...(callee.to === 'symbol'
            ? symbolStatus(callee)
            : { kind: 'may_dispatch', status: 'ambiguous', reason: 'several_targets' })
        }
      }
      const registers = user.facts.handoffs.some(
        ({ call, role }) => call === at && role === 'handle'
      )
      // Registering a handler doesn't call it. Whoever sends to it is found from the contract.
      if ((passed || inline) && !registers) {
        const { status, reason } =
          passed?.to === 'symbol' ? symbolStatus(passed) : { status: 'resolved' as const }
        yield {
          ...edge,
          candidates: alternatives(passed, node),
          kind: handedOver(callee),
          status: passed?.to === 'ambiguous' ? 'ambiguous' : status,
          reason: passed?.to === 'ambiguous' ? 'several_targets' : reason
        }
      }
    }
  }

  /** Everything that can send to a node through what one module registers it for. */
  private *registrations(user: IndexedModule, node: FlowNode): Generator<FlowEdge> {
    for (const [at, handoff] of user.facts.handoffs.entries()) {
      const { names: known, handler, scope, exposes = [] } = user.links.handoffs[at]!
      const endpoint = { module: user, at }
      const registration = { ...siteOf(endpoint), role: 'registration' as const }
      const cited = (edge: FlowEdge): FlowEdge => ({
        ...edge,
        citations: [...edge.citations, registration]
      })
      for (const { name, target } of exposes) {
        if (names(user.target(target), node)) {
          for (const edge of this.senders('preload-bridge', [name], node)) {
            yield cited(edge)
          }
        }
      }
      if (
        handoff.role !== 'handle' ||
        handler === undefined ||
        !names(user.target(handler), node) ||
        handoff.transport === 'preload-bridge'
      ) {
        continue
      }
      if (handoff.transport === 'plugin-command') {
        const { name } = handoff
        const manifest = this.modules.manifestOf(user.path)
        // A name registered on its own is never the one a template makes.
        const answers = (id: string) =>
          isNamed(known, id) ||
          (name.to === 'pattern' &&
            fitsPattern(id, name.parts) &&
            manifest !== null &&
            this.plugins
              .command(manifest, id)
              .some((route) => route.node && nodeKey(route.node) === nodeKey(node)))
        const declarations = manifest ? this.plugins.declared(manifest) : []
        for (const declared of declarations.filter(({ declaration: { handler: id } }) =>
          id === null ? false : answers(id)
        )) {
          for (const edge of this.declared(declared, node)) {
            yield name.to === 'pattern' && edge.status === 'resolved'
              ? { ...cited(edge), status: 'candidate', reason: 'computed_name' }
              : cited(edge)
          }
        }
        continue
      }
      if (!isPluginRequest(handoff.transport)) {
        for (const edge of this.senders(handoff.transport, known, node, scope)) {
          yield cited(edge)
        }
      }
    }
  }

  /** A file that only imports a declaration still depends on its contract. */
  private *imports(user: IndexedModule, node: FlowNode): Generator<FlowEdge> {
    for (const [at, targets] of user.links.names.entries()) {
      const found = targets.map((one) => user.target(one)).find((target) => names(target, node))
      if (found) {
        yield {
          kind: 'reference',
          status: found.to === 'ambiguous' ? 'ambiguous' : 'resolved',
          resolver: RESOLVERS.symbols,
          from: user.site(null),
          to: siteAt(node),
          declaration: declarationOf(node),
          citations: [user.cite('site', user.facts.imports[at]!.range)],
          candidates: alternatives(found, node),
          next: null
        }
        return
      }
    }
  }

  /** Calls of a method with this name on a value nobody can place, when few methods share it. */
  private *namesakes(node: FlowNode, member: string): Generator<FlowEdge> {
    if (this.modules.count(linkKey.member(member), MAX_NAMESAKES + 1) > MAX_NAMESAKES) {
      return
    }
    for (const module of this.modules.with(linkKey.memberCall(member))) {
      for (const [at, { target }] of module.links.calls.entries()) {
        const callee = module.target(target)
        if (callee.to !== 'dynamic' || callee.members.at(-1) !== member) {
          continue
        }
        const { owner, range } = module.facts.calls[at]!
        yield {
          kind: 'may_dispatch',
          status: 'dynamic',
          reason: 'member_name',
          resolver: RESOLVERS.symbols,
          from: module.site(owner),
          to: siteAt(node),
          target: describe(callee),
          declaration: declarationOf(node),
          citations: [module.cite('site', range)],
          call: { module, at },
          candidates: [],
          next: null,
          stop: 'unproven'
        }
      }
    }
  }
}
