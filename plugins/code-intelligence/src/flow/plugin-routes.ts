import type { HandoffTransport, PluginDeclaration } from '../extraction/module-facts'
import { isNamed } from '../resolution/handoff-linking'
import type { Citation } from './flow-contract'
import {
  deadEnd,
  withoutTests,
  type Candidate,
  type Endpoint,
  type HandoffRoutes,
  type Route
} from './handoff-routes'
import type { IndexedModule, IndexedModules } from './indexed-modules'

/** Names Quirky itself as the consumer. It has no manifest, so only the provider can vouch for it. */
const HOST_CONSUMER = 'quirky.host'

export type Declared = { manifest: IndexedModule; declaration: PluginDeclaration }

export type PluginRequest = {
  transport: 'plugin-request' | 'plugin-export'
  names: readonly string[]
  providers: readonly string[]
  /** Null when the code computes it, undefined when nobody named one. */
  version: number | null | undefined
  /** Undefined when nobody asked who sends. */
  consumer?: { key: string | null; manifest: IndexedModule | null }
}

const ASKS = { 'plugin-request': 'request', 'plugin-export': 'call' } as const
const ANSWERS = { 'plugin-request': 'provides', 'plugin-export': 'export' } as const

function declarations(
  manifest: IndexedModule,
  kind: PluginDeclaration['kind'],
  names?: readonly string[]
): Declared[] {
  return (manifest.facts.plugin?.declarations ?? [])
    .filter((one) => one.kind === kind && (!names || isNamed(names, one.name)))
    .map((declaration) => ({ manifest, declaration }))
}

export function citeDeclaration({ manifest, declaration }: Declared): Citation {
  return manifest.cite('declaration', declaration.range)
}

function contractLabel({ provider, name, version }: PluginDeclaration): string {
  return `${provider === null ? '' : `${provider} `}${name}${version === null ? '' : `@${version}`}`
}

/** A version the code computes may not be the one that was declared. */
function asWritten(version: number | null | undefined, routes: Route[]): Route[] {
  return version === null
    ? routes.map((route) =>
        route.status === 'resolved'
          ? { ...route, status: 'candidate', reason: 'computed_version' }
          : route
      )
    : routes
}

/** Follows what plugins declare to what their workers register. */
export class PluginRoutes {
  constructor(
    private readonly modules: IndexedModules,
    private readonly handoffs: HandoffRoutes
  ) {}

  manifestsOf(...keys: readonly string[]): IndexedModule[] {
    return this.modules.manifests().filter(({ facts }) => isNamed(keys, facts.plugin!.key))
  }

  /** Where a scoped request leads, checked the way the host checks it: both sides must declare it. */
  request(asked: PluginRequest): Route[] {
    const { transport, names, providers, consumer } = asked
    const from = consumer?.manifest ?? null
    if (names.length === 0 || providers.length === 0) {
      const possible = from
        ? declarations(from, ASKS[transport]).filter(
            ({ declaration }) =>
              providers.length === 0 || isNamed(providers, declaration.provider ?? '')
          )
        : []
      return [
        deadEnd(
          'dynamic',
          names.length === 0 ? 'dynamic_name' : 'dynamic_provider',
          [],
          possible.map(({ manifest, declaration }): Candidate => ({
            path: manifest.path,
            symbol: contractLabel(declaration)
          }))
        )
      ]
    }
    const refusal = this.undeclared(asked)
    if (refusal) {
      return [refusal]
    }
    const manifests = this.manifestsOf(...providers)
    if (manifests.length === 0) {
      return [deadEnd('unresolved', 'provider_absent')]
    }
    const routes = asWritten(
      asked.version,
      manifests.flatMap((manifest) => this.provided(manifest, asked))
    )
    return manifests.length > 1
      ? routes.map((route) => ({ ...route, status: 'ambiguous', reason: 'multiple_providers' }))
      : routes
  }

  /** The command of one plugin, as its worker registers it. */
  command(manifest: IndexedModule, id: string, declared: Citation[] = []): Route[] {
    const own = (endpoint: Endpoint) => this.modules.manifestOf(endpoint.module.path) === manifest
    const found = withoutTests(
      this.handoffs.endpoints('plugin-command', 'handle', [id]).filter(own)
    )
    return found.length > 0
      ? this.handoffs.registered(found, false, declared)
      : this.handoffs.computed(
          [id],
          this.handoffs.open('plugin-command', 'handle').filter(own),
          'handler_not_registered',
          declared
        )
  }

  job(manifest: IndexedModule | null, names: readonly string[], version?: number | null): Route[] {
    if (names.length === 0) {
      return [deadEnd('dynamic', 'dynamic_name')]
    }
    if (!manifest) {
      return [deadEnd('unresolved', 'no_manifest')]
    }
    const found = declarations(manifest, 'job', names)
    const fitting = found.filter(
      ({ declaration }) => version == null || declaration.version === version
    )
    if (fitting.length === 0) {
      return [
        deadEnd(
          'unresolved',
          found.length > 0 ? 'incompatible_version' : 'job_not_declared',
          found.map(citeDeclaration)
        )
      ]
    }
    return asWritten(
      version,
      fitting.flatMap((one) =>
        this.command(manifest, one.declaration.handler ?? '', [citeDeclaration(one)])
      )
    )
  }

  declared(manifest: IndexedModule): Declared[] {
    return (manifest.facts.plugin?.declarations ?? []).map((declaration) => ({
      manifest,
      declaration
    }))
  }

  /** The places that send a request, each with what the host would make of it. */
  senders(
    transport: 'plugin-request' | 'plugin-export',
    { manifest, declaration }: Declared
  ): { endpoint: Endpoint; route: Route }[] {
    const provider = manifest.facts.plugin!.key
    const { name } = declaration
    const named = this.handoffs.endpoints(transport, 'send', [name]).filter(({ module, at }) => {
      const { providers = [] } = module.links.handoffs[at]!
      return providers.length === 0 || isNamed(providers, provider)
    })
    const open = this.handoffs.open(transport, 'send').filter(({ module, at }) => {
      const { providers = [] } = module.links.handoffs[at]!
      const { name: sent } = module.facts.handoffs[at]!
      const forwarded = module.facts.handoffs.some((one) => one.forwarded)
      const consumer = this.modules.manifestOf(module.path)
      // A sender that takes the name from its caller is found where the name is written.
      return (
        !(sent.to === 'dynamic' && sent.reason === 'parameter' && forwarded) &&
        (providers.length === 0 || isNamed(providers, provider)) &&
        consumer !== null &&
        declarations(consumer, ASKS[transport], [name]).some(
          (one) => one.declaration.provider === provider
        )
      )
    })
    return [...named, ...open].flatMap((endpoint) => {
      const [route = deadEnd('unresolved', 'provider_absent')] = this.request(
        this.sent(endpoint, transport)
      )
      const { version } = endpoint.module.facts.handoffs[endpoint.at]!
      // A request that reaches another version of the operation is no caller of this one.
      return version != null && version !== declaration.version && route.node
        ? []
        : [{ endpoint, route }]
    })
  }

  /** What one call in the code asks for. */
  sent({ module, at }: Endpoint, transport: PluginRequest['transport']): PluginRequest {
    const { names, providers = [] } = module.links.handoffs[at]!
    const { version } = module.facts.handoffs[at]!
    const manifest = this.modules.manifestOf(module.path)
    return {
      transport,
      names,
      providers,
      version,
      consumer: { key: manifest?.facts.plugin?.key ?? null, manifest }
    }
  }

  private undeclared({ transport, names, providers, version, consumer }: PluginRequest) {
    if (!consumer || consumer.key === HOST_CONSUMER) {
      return null
    }
    if (!consumer.manifest) {
      return deadEnd('unresolved', 'consumer_absent')
    }
    const asked = declarations(consumer.manifest, ASKS[transport], names).filter(
      ({ declaration }) => isNamed(providers, declaration.provider ?? '')
    )
    const cited = asked.map(citeDeclaration)
    return asked.length === 0
      ? deadEnd('unresolved', 'request_not_declared')
      : version != null && !asked.some(({ declaration }) => declaration.version === version)
        ? deadEnd('unresolved', 'incompatible_version', cited)
        : null
  }

  private provided(
    manifest: IndexedModule,
    { transport, names, version, consumer }: PluginRequest
  ): Route[] {
    const offered = declarations(manifest, ANSWERS[transport], names)
    const cited = offered.map(citeDeclaration)
    if (offered.length === 0) {
      return [deadEnd('unresolved', 'operation_not_provided')]
    }
    const fitting = offered.filter(
      ({ declaration }) => version == null || declaration.version === version
    )
    if (fitting.length === 0) {
      return [deadEnd('unresolved', 'incompatible_version', cited)]
    }
    const allowed = fitting.filter(
      ({ declaration }) =>
        !consumer || (consumer.key !== null && declaration.consumers.includes(consumer.key))
    )
    if (allowed.length === 0) {
      return [deadEnd('unresolved', 'consumer_not_allowed', fitting.map(citeDeclaration))]
    }
    const routes = allowed.flatMap((one) =>
      this.command(manifest, one.declaration.handler ?? '', [citeDeclaration(one)])
    )
    return allowed.length > 1
      ? routes.map((route) => ({ ...route, status: 'ambiguous', reason: 'several_versions' }))
      : routes
  }
}

export function isPluginRequest(
  transport: HandoffTransport
): transport is PluginRequest['transport'] {
  return transport === 'plugin-request' || transport === 'plugin-export'
}
