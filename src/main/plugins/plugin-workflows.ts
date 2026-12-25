import { dispatchScopedAgentUsage, type AgentUsagePort } from './plugin-agent-usage'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import type { ExecutionSnapshotsPort } from './plugin-execution-snapshots'
import {
  dispatchGenericHostContractMethod,
  isGenericHostContractMethod,
  type GenericHostPorts
} from './plugin-host-contract-dispatch'
import { PluginLanguageNavigation } from './plugin-language-navigation'
import { PluginOwnerApprovalBroker } from './plugin-owner-approvals'
import { sendProjectAlert, type DispatchProjectAlert } from './plugin-project-alerts'
import { inspectScopedRepository, type InspectRepository } from './plugin-repository-reviews'
import { ScopedPullRequests, type SubscribeToPullRequests } from './plugin-pull-requests'
import { canReadExport, readPluginExport } from './plugin-exports'
import { checkAvailability, verifyPluginRequest, type RequestScope } from './plugin-requests'
import {
  approvedCatalog,
  eventProject,
  profileDataDirectory,
  type ProjectIdentities
} from './plugin-project-scopes'
import type { PluginServiceOptions } from './plugin-service-options'
import { PluginSourceSnapshots } from './plugin-source-snapshots'
import type { PluginWorkerController } from './plugin-worker-controller'
import { z } from 'zod'
import { type Completion, workflowKey } from '../../shared/plugins/plugin-workflows'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { jobClaim, operationDigest, type WorkflowIdentity } from './plugin-workflow-store'
import { PluginWorkflowClient } from './plugin-workflow-client'
import { PluginWorkstreamReads } from './plugin-workstream-reads'

export type WorkflowPorts = {
  completed: (project: string) => Completion[]
  inspect: (project: string, session: string) => Promise<unknown>
  start: (project: string, source: string, prompt: string, check: () => void) => Promise<unknown>
  message: (project: string, session: string, prompt: string, check: () => void) => Promise<unknown>
}
type Active = {
  identity: WorkflowIdentity
  plugin: ValidDiscoveredPlugin
  seen: Set<string>
  running: boolean
  abort: AbortController
}
export type WorkflowDispatch = (
  key: string,
  command: string,
  input: unknown,
  caller?: { kind: 'job'; subject: string }
) => Promise<unknown>
export class PluginWorkflows {
  private readonly reviews: ScopedPullRequests
  private active = new Map<string, Active>()
  private db: PluginWorkflowClient
  private timer?: ReturnType<typeof setInterval>
  private readonly leases: PluginExecutionLeaseRegistry
  private readonly approvals: PluginOwnerApprovalBroker
  private readonly workstreamReads: PluginWorkstreamReads
  private readonly sources: PluginSourceSnapshots
  private readonly languages: PluginLanguageNavigation
  constructor(
    private readonly directory: string,
    private ports: WorkflowPorts | undefined,
    private invoke: WorkflowDispatch,
    private approved: (plugin: ValidDiscoveredPlugin) => boolean,
    private event: (plugin: string, event: Completion) => Promise<void>,
    private readonly catalog?: () => Promise<ProjectIdentities>,
    private readonly ensure?: PluginWorkerController['ensure'],
    subscribe?: SubscribeToPullRequests,
    private readonly inspectRepository?: InspectRepository,
    private readonly dispatchProjectAlert?: DispatchProjectAlert,
    private readonly botItems?: PluginServiceOptions['botItems'],
    executionSnapshots?: ExecutionSnapshotsPort,
    private readonly agentUsage?: AgentUsagePort,
    private readonly genericHostPorts?: GenericHostPorts
  ) {
    this.reviews = new ScopedPullRequests(subscribe, catalog, approved, ensure)
    this.db = new PluginWorkflowClient(directory)
    this.leases = genericHostPorts?.executionLeases ?? new PluginExecutionLeaseRegistry()
    this.approvals = genericHostPorts?.ownerApprovals ?? new PluginOwnerApprovalBroker()
    this.sources = new PluginSourceSnapshots(catalog, genericHostPorts)
    this.languages = new PluginLanguageNavigation(catalog, genericHostPorts)
    this.workstreamReads = new PluginWorkstreamReads(this.leases, {
      catalog,
      executionSnapshots,
      ensure,
      approved,
      find: (key) => this.active.get(key)?.plugin
    })
  }
  private identity(
    plugin: ValidDiscoveredPlugin,
    projectId: string,
    generation: string
  ): WorkflowIdentity {
    const { pluginKey, manifest } = plugin
    const guard = new Int32Array(new SharedArrayBuffer(4))
    Atomics.store(guard, 0, 1)
    return {
      launchLimit: Math.max(
        0,
        Number.parseInt(process.env.QUIRKY_PLUGIN_LAUNCH_LIMIT ?? '0', 10) || 0
      ),
      projectId,
      pluginKey,
      scope: operationDigest([
        plugin.grantKey ?? plugin.dataNamespace ?? 'installed',
        pluginKey,
        projectId
      ]),
      generation,
      guard,
      range: manifest.dataSchema,
      schema: manifest.dataSchema?.write ?? 1,
      handlers: manifest.contributes.jobs ?? []
    }
  }
  async purge(plugin: ValidDiscoveredPlugin) {
    if (this.active.has(plugin.pluginKey)) {
      throw new Error('busy')
    }
    if (plugin.projectId) {
      const identity = this.identity(plugin, plugin.projectId, 'purge')
      try {
        await this.db.call(identity, 'purge', {})
      } finally {
        if (!this.active.size) {
          this.db.close()
        }
      }
    }
  }
  async migrate(plugin: ValidDiscoveredPlugin, signal: AbortSignal) {
    if (!plugin.projectId || !plugin.manifest.requires?.records) {
      return
    }
    const identity = this.identity(plugin, plugin.projectId, plugin.generation ?? 'prepare')
    const stop = () => Atomics.store(identity.guard, 0, 0)
    signal.addEventListener('abort', stop, { once: true })
    try {
      if (signal.aborted) {
        throw new Error('stale_generation')
      }
      await this.db.call(identity, 'migrate', {})
    } finally {
      stop()
      signal.removeEventListener('abort', stop)
    }
  }
  private revoke(key: string) {
    const old = this.active.get(key)
    if (old) {
      Atomics.store(old.identity.guard, 0, 0)
      old.abort.abort()
      this.active.delete(key)
      this.leases.revokePlugin(key)
      this.workstreamReads.revokePlugin(key)
      this.sources.revokePlugin(key)
      this.languages.revokePlugin(key)
    }
  }
  reconcile(plugins: ValidDiscoveredPlugin[]) {
    this.reviews.reconcile(plugins)
    for (const [key, prior] of this.active) {
      if (
        !plugins.some(
          (p) =>
            p.pluginKey === key &&
            p.generation === prior.identity.generation &&
            p.projectId === prior.plugin.projectId
        )
      ) {
        this.revoke(key)
      }
    }
    for (const plugin of plugins) {
      const { projectId, pluginKey, generation, manifest } = plugin
      if (
        !projectId ||
        !generation ||
        manifest.pluginApi !== 2 ||
        !(
          manifest.contributes.exports?.length ||
          Object.keys(manifest.requires ?? {}).some((c) =>
            ['jobs', 'records', 'agents', 'plugins', 'projects', 'profile'].includes(c)
          )
        )
      ) {
        continue
      }
      const prior = this.active.get(pluginKey)
      if (prior) {
        prior.plugin = plugin
        continue
      }
      this.active.set(pluginKey, {
        identity: this.identity(plugin, projectId, generation),
        plugin,
        seen: new Set(),
        running: false,
        abort: new AbortController()
      })
    }
    const scheduled = [...this.active.values()].some(
      (a) =>
        a.identity.handlers.length ||
        a.plugin.manifest.contributes.events.some((e) => e.on === 'agent.session.completed')
    )
    if (!this.active.size) {
      this.db.close()
    }
    if (!scheduled) {
      clearInterval(this.timer)
      this.timer = undefined
      return
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), 2000)
      this.timer.unref()
    }
  }
  private require(key: string, generation?: string) {
    const current = this.active.get(key)
    if (!current || current.identity.generation !== generation || !this.approved(current.plugin)) {
      throw new Error('stale_generation')
    }
    return current
  }
  private tick() {
    for (const active of this.active.values()) {
      if (active.running || !this.approved(active.plugin)) {
        continue
      }
      active.running = true
      void this.advance(active)
        .catch(() => {})
        .finally(() => {
          active.running = false
        })
    }
  }
  private async advance({ identity, plugin, seen }: Active) {
    const key = plugin.pluginKey
    if (plugin.manifest.contributes.events.some((e) => e.on === 'agent.session.completed')) {
      const events = (plugin.projectScopes ?? [plugin.projectId!]).flatMap(
        (key) => this.ports?.completed(key) ?? []
      )
      for (const item of events.filter((e) => !seen.has(e.eventId)).slice(0, 8)) {
        this.require(key, identity.generation)
        const request = { operationId: item.eventId }
        if (
          (await this.db.call(identity, 'delivered', request)) ||
          (await this.db.call(identity, 'owned', { session: item.session }))
        ) {
          seen.add(item.eventId)
          continue
        }
        this.require(key, identity.generation)
        try {
          await this.event(key, item)
        } catch {
          // A failed notification must not starve unrelated, already due jobs.
          continue
        }
        await this.db.call(identity, 'acknowledge', request)
        seen.add(item.eventId)
      }
    }
    if (!identity.handlers.length) {
      return
    }
    for (const job of plugin.manifest.contributes.jobs ?? []) {
      const operationId = `activate:${operationDigest([job.id, job.version])}`
      if (job.onActivation && !seen.has(operationId)) {
        await this.db.call(identity, 'jobs.enqueue', {
          operationId,
          handler: job.id,
          version: job.version,
          checkpoint: null,
          dueAt: 0
        })
        seen.add(operationId)
      }
    }
    const next = jobClaim.parse(await this.db.call(identity, 'claim', {}))
    if (!next) {
      return
    }
    this.require(key, identity.generation)
    const handler = plugin.manifest.contributes.jobs?.find(
      (h) => h.id === next.job.handler && h.version === next.job.version
    )
    if (!handler) {
      return
    }
    await this.invoke(key, handler.command, next, { kind: 'job', subject: next.job.jobId })
  }
  bind(plugin: ValidDiscoveredPlugin, scope?: RequestScope) {
    const { pluginKey, generation } = plugin
    return async (method: string, input: unknown) => {
      const active = this.require(pluginKey, generation)
      const check = () => {
        scope?.check()
        this.require(pluginKey, generation)
      }
      const args = z.record(z.string(), z.unknown()).parse(input)
      const project = eventProject(active.plugin, method, args.projectKey)
      const call = (name: string, data: unknown) => this.db.call(active.identity, name, data)
      if (isGenericHostContractMethod(method)) {
        return dispatchGenericHostContractMethod(
          active.plugin,
          method,
          input,
          {
            ...this.genericHostPorts,
            catalog: this.catalog,
            leases: this.leases,
            approvals: this.approvals,
            sources: this.sources,
            languages: this.languages,
            authorizeSessionLaunch: scope?.authorizeSessionLaunch
          },
          check
        )
      }
      switch (method) {
        case 'botItems.list':
        case 'botItems.execute':
          if (!this.botItems) {
            throw new Error('unsupported_contract')
          }
          return this.botItems(active.plugin, method, input, this.catalog, call, check)
        case 'projectAlerts.send':
          return sendProjectAlert(active.plugin, input, call, check, this.dispatchProjectAlert)
        case 'executionSnapshots.readState':
        case 'executionSnapshots.run':
          return this.workstreamReads.dispatch(
            active.plugin,
            method,
            input,
            check,
            active.abort.signal
          )
        case 'agentUsage.changes':
        case 'agentUsage.session':
          return dispatchScopedAgentUsage(active.plugin, method, input, this.agentUsage, check)
        case 'repositoryReviews.inspect':
          return inspectScopedRepository(
            active.plugin,
            input,
            this.catalog,
            this.inspectRepository,
            check,
            (query) => this.workstreamReads.authorizeRepository(active.plugin, query, check)
          )
        case 'projects.catalog': {
          if (
            !this.catalog ||
            !plugin.projectScopes?.length ||
            !plugin.manifest.requires?.projects
          ) {
            throw new Error('scope_denied')
          }
          const identities = await this.catalog()
          check()
          return approvedCatalog(identities, plugin.projectScopes)
        }
        case 'profile.directory': {
          if (!plugin.projectScopes?.length || !plugin.manifest.requires?.profile) {
            throw new Error('scope_denied')
          }
          return {
            path: profileDataDirectory(this.directory, pluginKey),
            generation: active.identity.generation
          }
        }
        case 'availability.check':
          return checkAvailability(
            active.plugin,
            args,
            (key) => this.active.get(key)?.plugin,
            this.approved
          )
        case 'requests.verify':
          return verifyPluginRequest(
            active.plugin,
            args,
            (key) => this.active.get(key)?.plugin,
            this.approved
          )
        case 'requests.send':
          return this.workstreamReads.send(active.plugin, args, scope)
        case 'plugins.call': {
          const target = z.string().parse(args.pluginKey)
          if (
            target === pluginKey ||
            !plugin.manifest.contributes.calls?.some(
              (c) => c.pluginKey === target && c.name === args.name && c.version === args.version
            )
          ) {
            throw new Error('scope_denied')
          }
          return this.callExport(target, project, pluginKey, args.name, args.version, args.input)
        }
        case 'agents.completed': {
          const list = this.ports?.completed(project) ?? []
          const offset =
            args.cursor === undefined ? 0 : list.findIndex((e) => e.cursor === args.cursor) + 1
          if (args.cursor !== undefined && !offset) {
            throw new Error('cursor_expired')
          }
          const items = list.slice(offset, offset + z.number().parse(args.limit))
          return {
            items,
            cursor: offset + items.length < list.length ? items.at(-1)?.cursor : null
          }
        }
        case 'agents.inspect':
        case 'agents.message':
          if (!(await call('owned', { session: args.session }))) {
            throw new Error('scope_denied')
          }
          if (method === 'agents.inspect') {
            return this.ports?.inspect(project, workflowKey.parse(args.session))
          }
          break
      }
      if (method === 'agents.start' || method === 'agents.message') {
        if (!this.ports) {
          throw new Error('unsupported_contract')
        }
        const { lease, ...payload } = args
        const request = {
          kind: method,
          operationId: args.operationId,
          lease,
          digest: operationDigest(payload)
        }
        const prior = await call('authorize', request)
        if (prior) {
          return prior
        }
        check()
        const prompt = z.string().parse(args.prompt)
        const result =
          method === 'agents.start'
            ? await this.ports.start(project, workflowKey.parse(args.source), prompt, check)
            : await this.ports.message(project, workflowKey.parse(args.session), prompt, check)
        return call('complete', { ...request, result })
      }
      return call(method, input)
    }
  }
  exportsFor(project: string | undefined, consumer: string) {
    return [...this.active.values()]
      .flatMap(({ plugin }) => {
        if (!project || !canReadExport(plugin, project, consumer) || !this.approved(plugin)) {
          return []
        }
        return (
          plugin.manifest.contributes.exports
            ?.filter((e) => e.consumers.includes(consumer))
            .map(({ name, version, input, output }) => ({
              pluginKey: plugin.pluginKey,
              name,
              version,
              input,
              output
            })) ?? []
        )
      })
      .slice(0, 128)
  }
  async callExport(
    target: string,
    project: string,
    consumer: string,
    name: unknown,
    version: unknown,
    input: unknown
  ) {
    const plugin = this.active.get(target)?.plugin
    const item = plugin?.manifest.contributes.exports?.find(
      (e) => e.name === name && e.version === version && e.consumers.includes(consumer)
    )
    if (!plugin || !canReadExport(plugin, project, consumer) || !item) {
      throw new Error('scope_denied')
    }
    this.require(target, plugin.generation)
    const value = await readPluginExport(plugin, project, item, input, this.ensure, this.invoke)
    this.require(target, plugin.generation)
    return value
  }
  close() {
    this.reviews.reconcile([])
    clearInterval(this.timer)
    for (const key of this.active.keys()) {
      this.revoke(key)
    }
    this.db.close()
  }
}
