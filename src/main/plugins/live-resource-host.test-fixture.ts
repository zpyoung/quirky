import {
  readDerivationRequest,
  readResourceRequest,
  resolveResourceResume,
  type ResourceDerivationRequest,
  type ResourceProviderFrame,
  type ResourceProviderRequest
} from '../../packages/plugin-sdk/live-resources'
import { BUILD_RESOURCE_DECLARATION } from '../../packages/plugin-sdk/live-resources-fixtures'
import { liveResourceOpenResult } from '../../shared/plugins/live-resources'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { LiveResourcePorts } from './live-resource-grants'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginAuditEntry } from './plugin-audit-log'
import type { PluginWorkerHandle } from './plugin-host-process'
import type { ProjectIdentities } from './plugin-project-scopes'
import type { AgentChat } from './plugin-requests'
import type { PublishResourceViewCard } from './plugin-resource-views'
import { authorizeSource } from './plugin-source-identity'
import { PluginWorkflows } from './plugin-workflows'

export const PROJECT = 'project:service'
export const FOLDER = 'folder:notes'
export const BUILD = { provider: 'lab.builds', type: 'build', key: 'bld_7f3a' }
export const HANDLER = BUILD_RESOURCE_DECLARATION.handler
/** The project's worktree and the folder, as the host knows them. The IDs carry paths. */
export const WORKTREE_WORKSPACE = 'worktree:repo-1::/srv/private/checkout'
export const IDENTITIES: ProjectIdentities = {
  projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['repo-1'] }],
  folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
  repos: [{ id: 'repo-1', projectGroupId: null }],
  worktrees: [{ id: 'repo-1::/srv/private/checkout', repoId: 'repo-1', projectId: 'service' }],
  groups: []
}
export const OWNER: PluginInvocation = {
  kind: 'desktop',
  subject: 'trusted-local:desktop',
  projectKeys: [PROJECT, FOLDER]
}

const manifestBase = {
  manifestVersion: 1,
  pluginApi: 2,
  publisher: 'lab',
  version: '1.0.0',
  main: 'worker.mjs',
  engines: { quirky: '>=1.0.0' },
  requires: { commands: 1, projects: 1, invocation: 1, liveResources: 1 }
}

export function providerManifest(declaration: object = {}, change: object = {}) {
  return {
    ...manifestBase,
    id: 'builds',
    name: 'Builds',
    capabilities: [{ kind: 'projects:read' }, { kind: 'liveResources:provide' }],
    contributes: {
      liveResources: [
        { ...BUILD_RESOURCE_DECLARATION, consumers: ['lab.board', 'lab.rival'], ...declaration }
      ]
    },
    ...change
  }
}

export function readerManifest(id = 'board', schemas = [1, 2]) {
  return {
    ...manifestBase,
    id,
    name: id,
    capabilities: [{ kind: 'projects:read' }, { kind: 'liveResources:read' }],
    contributes: {
      liveResourceReads: [
        { pluginKey: BUILD.provider, type: BUILD.type, schemas },
        { pluginKey: BUILD.provider, type: 'deploy', schemas }
      ]
    }
  }
}

/** The same reader, whose tools give agents a catalog. */
export function catalogReaderManifest(id?: string, schemas?: number[]) {
  const reader = readerManifest(id, schemas)
  return {
    ...reader,
    requires: { ...reader.requires, tools: 1, toolSource: 1, resourceCatalog: 1 },
    capabilities: [...reader.capabilities, { kind: 'toolSource:read' }],
    contributes: {
      ...reader.contributes,
      commands: [{ id: 'tools', title: 'Tools' }],
      tools: 'tools'
    }
  }
}

/** A build service with two schema versions and one record per build. */
export class FakeBuilds {
  epoch = 'e1'
  revision = 1
  /** Raise it to forget earlier changes. */
  oldestRevision = 0
  readonly builds = new Map([[BUILD.key, { title: 'Nightly', status: 'running' }]])

  set(key: string, build: { title: string; status: string }) {
    this.revision += 1
    this.builds.set(key, build)
  }

  answer({ key, schema, since }: ResourceProviderRequest): ResourceProviderFrame {
    const { epoch, revision, oldestRevision } = this
    const build = this.builds.get(key)
    if (!build) {
      return { kind: 'missing' }
    }
    const value =
      schema === 1 ? build : { ...build, cost: { micros: 1200, currency: 'USD' }, reviewer: null }
    const record = { id: 'summary', value }
    const current: Omit<Extract<ResourceProviderFrame, { kind: 'change' }>, 'kind' | 'base'> = {
      cursor: { schema, epoch, revision },
      freshness: { observedAt: 1, staleAt: null },
      coverage: { state: 'complete', missing: [] },
      health: { state: 'healthy', reason: null },
      changed: [record],
      removed: []
    }
    const resume = since && resolveResourceResume({ epoch, revision, oldestRevision }, since)
    if (resume?.ok) {
      const base = resume.afterRevision
      return { ...current, kind: 'change', base, changed: base < revision ? [record] : [] }
    }
    const { changed: records, removed: _removed, ...rest } = current
    return { ...rest, kind: 'snapshot', reset: resume?.reset ?? null, records }
  }
}

/** The real host path from a worker's call to the provider, with only the workers replaced. */
export function liveResourceHost({
  directory = '/unused',
  publishResourceViewCard
}: { directory?: string; publishResourceViewCard?: PublishResourceViewCard } = {}) {
  const grants: Record<string, string[]> = {}
  const denied = new Set<string>()
  const audited: PluginAuditEntry[] = []
  const plugins = new Map<string, ValidDiscoveredPlugin>()
  const source = new FakeBuilds()
  const calls: { command: string; request: ResourceProviderRequest; invocation: unknown }[] = []
  const derivations: { request: ResourceDerivationRequest; invocation: unknown }[] = []
  const hooks: {
    answer: (request: ResourceProviderRequest) => unknown
    derive: (request: ResourceDerivationRequest) => unknown
    /** Answers what one plugin asks of another. */
    provide: (input: unknown, invocation: unknown) => unknown
  } = {
    answer: (request) => source.answer(request),
    derive: () => {
      throw new Error('nothing derived')
    },
    provide: () => {
      throw new Error('nothing provided')
    }
  }
  const invokeCommand: PluginWorkerHandle['invokeCommand'] = async (command, input, invocation) => {
    if (command.startsWith('provide.')) {
      return hooks.provide(input, invocation)
    }
    if (typeof input === 'object' && input !== null && 'sources' in input) {
      const request = readDerivationRequest(input)
      derivations.push({ request, invocation })
      return hooks.derive(request)
    }
    const request = readResourceRequest(input)
    calls.push({ command, request, invocation })
    return hooks.answer(request)
  }
  const ports = {
    find: (key) => plugins.get(key),
    approved: (plugin) =>
      plugins.get(plugin.pluginKey)?.generation === plugin.generation &&
      !denied.has(plugin.pluginKey),
    ensure: async () => ({
      commands: [],
      invokeCommand,
      deliverEvent: () => {},
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: () => {},
      onExit: () => {}
    }),
    projectGrants: () => grants
  } satisfies LiveResourcePorts
  const identities = { current: IDENTITIES }
  const workflows = new PluginWorkflows(
    directory,
    undefined,
    async () => undefined,
    ports.approved,
    async () => {},
    async () => identities.current,
    ports.ensure,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      projectGrants: ports.projectGrants,
      publishResourceViewCard,
      audit: {
        record: async (entry) => {
          audited.push(entry)
        }
      }
    }
  )
  const reconcile = () =>
    workflows.reconcile([...plugins.values()].filter(({ pluginKey }) => !denied.has(pluginKey)))
  let generation = 0

  return {
    grants,
    denied,
    audited,
    source,
    calls,
    derivations,
    hooks,
    ports,
    identities,
    workflows,
    reconcile,
    /** Installs a plugin, or reloads the one that has its key. */
    install(manifest: object, projects = [PROJECT, FOLDER]) {
      const parsed = pluginManifestSchema.parse(manifest)
      const pluginKey = `${parsed.publisher}.${parsed.id}`
      grants[pluginKey] = projects
      generation += 1
      const plugin = authorizeSource(
        {
          pluginKey,
          rootDir: '/plugin',
          isDev: false,
          contentHash: 'a'.repeat(64),
          consentFingerprint: '',
          generation: `generation-${generation}`,
          manifest: parsed
        },
        'installed',
        { projectGrants: () => grants }
      )
      if ('error' in plugin) {
        throw new Error(plugin.error)
      }
      plugins.set(pluginKey, plugin)
      reconcile()
      return {
        /** `check` throws once the command behind the call has ended. */
        call: (method: string, input: object, caller = OWNER, check = () => {}, chat?: AgentChat) =>
          workflows.bind(plugin, { check, caller, chat })(method, input),
        open: async (input: object = {}) =>
          liveResourceOpenResult.parse(
            await workflows.bind(plugin)('liveResources.open', {
              projectKey: PROJECT,
              resource: BUILD,
              ...input
            })
          )
      }
    },
    uninstall(pluginKey: string) {
      plugins.delete(pluginKey)
      reconcile()
    }
  }
}
export type LiveResourceHost = ReturnType<typeof liveResourceHost>
export type LiveResourceReader = ReturnType<LiveResourceHost['install']>

export async function opened(reader: LiveResourceReader, input: object = {}) {
  const result = await reader.open(input)
  if (result.status !== 'open') {
    throw new Error(result.reason)
  }
  return result.frame
}
