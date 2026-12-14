import { sendPluginRequest, verifyPluginRequest } from './plugin-requests'
import {
  approvedCatalog,
  profileDataDirectory,
  type ProjectIdentities
} from './plugin-project-scopes'
import type { PluginServiceOptions } from './plugin-service-options'
import type { PluginWorkerController } from './plugin-worker-controller'
import { z } from 'zod'
import {
  proposalSchema,
  type Proposal,
  type Completion,
  workflowKey
} from '../../shared/plugins/plugin-workflows'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { jobClaim, operationDigest, type WorkflowIdentity } from './plugin-workflow-store'
import { PluginWorkflowClient } from './plugin-workflow-client'

export type WorkflowPorts = {
  completed: (project: string) => Completion[]
  inspect: (project: string, session: string) => Promise<unknown>
  start: (project: string, source: string, prompt: string, check: () => void) => Promise<unknown>
  message: (project: string, session: string, prompt: string, check: () => void) => Promise<unknown>
  issues: (project: string, limit: number) => Promise<{ id: string; title: string }[]>
  issueTarget: (
    project: string
  ) => Promise<{ workspace: string; projectKeys: string[]; baseRevision: number }>
  create: (project: string, proposal: Proposal, check: () => void) => Promise<string>
}
type Active = {
  identity: WorkflowIdentity
  plugin: ValidDiscoveredPlugin
  seen: Set<string>
  running: boolean
}
type Dispatch = (
  key: string,
  command: string,
  input: unknown,
  caller?: { kind: 'job'; subject: string }
) => Promise<unknown>
export class PluginWorkflows {
  private active = new Map<string, Active>()
  private db: PluginWorkflowClient
  private timer?: ReturnType<typeof setInterval>
  constructor(
    private readonly directory: string,
    private ports: WorkflowPorts | undefined,
    private invoke: Dispatch,
    private approved: (plugin: ValidDiscoveredPlugin) => boolean,
    private event: (plugin: string, event: Completion) => Promise<void>,
    private readonly catalog?: () => Promise<ProjectIdentities>,
    private readonly ensure?: PluginWorkerController['ensure']
  ) {
    this.db = new PluginWorkflowClient(directory)
  }
  private identity(
    plugin: ValidDiscoveredPlugin,
    projectId: string,
    generation: string
  ): WorkflowIdentity {
    const { pluginKey, manifest } = plugin
    const guard = new Int32Array(new SharedArrayBuffer(4))
    Atomics.store(guard, 0, 1)
    const identity = {
      launchLimit: Math.max(
        0,
        Number.parseInt(process.env.QUIRKY_PLUGIN_LAUNCH_LIMIT ?? '0', 10) || 0
      ),
      projectId,
      pluginKey,
      codeRevision: plugin.revision ?? generation,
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

    return identity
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
      this.active.delete(key)
    }
  }
  reconcile(plugins: ValidDiscoveredPlugin[]) {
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
            ['jobs', 'records', 'agents', 'issues', 'plugins', 'projects', 'profile'].includes(c)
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
      const identity = this.identity(plugin, projectId, generation)
      this.active.set(pluginKey, { identity, plugin, seen: new Set(), running: false })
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
      const events = this.ports?.completed(plugin.projectId!) ?? []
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
  bind(plugin: ValidDiscoveredPlugin) {
    const { pluginKey, generation } = plugin
    return async (method: string, input: unknown) => {
      const active = this.require(pluginKey, generation)
      const check = () => {
        this.require(pluginKey, generation)
      }
      const project = active.plugin.projectId!
      const args = z.record(z.string(), z.unknown()).parse(input)
      const call = (name: string, data: unknown) => this.db.call(active.identity, name, data)
      switch (method) {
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
        case 'requests.verify':
          return verifyPluginRequest(
            active.plugin,
            args,
            (key) => this.active.get(key)?.plugin,
            this.approved
          )
        case 'requests.send': {
          return sendPluginRequest(
            active.plugin,
            args,
            (key) => this.active.get(key)?.plugin,
            this.approved,
            this.ensure
          )
        }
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
        case 'issues.proposeChange': {
          if (!this.ports) {
            throw new Error('unsupported_contract')
          }
          const target = await this.ports.issueTarget(project)
          check()
          return call(method, { ...args, ...target })
        }
        case 'issues.list':
          return this.ports?.issues(project, z.number().parse(args.limit))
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
        if (!project || plugin.projectId !== project || !this.approved(plugin)) {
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
    if (!plugin || plugin.projectId !== project || !item) {
      throw new Error('scope_denied')
    }
    this.require(target, plugin.generation)
    const params =
      item.input === 'empty'
        ? z.strictObject({}).parse(input)
        : z.strictObject({ id: workflowKey }).parse(input)
    const value = await this.invoke(target, item.command, params)
    if (Buffer.byteLength(JSON.stringify(value ?? null)) > 65536) {
      throw new Error('payload_too_large')
    }
    this.require(target, plugin.generation)
    const results = {
      'status-list': z.array(z.strictObject({ id: workflowKey, status: workflowKey })).max(100),
      text: z.string().max(16384),
      number: z.number()
    }
    return results[item.output].parse(value)
  }
  async proposals(key: string, generation: string) {
    const { identity } = this.require(key, generation)
    return z.array(proposalSchema).parse(await this.db.call(identity, 'proposals', {}))
  }
  async decide(
    key: string,
    generation: string,
    request: { operationId: string; digest: string; approve: boolean }
  ) {
    const active = this.require(key, generation)
    if (
      !this.ports ||
      !active.plugin.manifest.capabilities.some((c) => c.kind === 'issues:propose')
    ) {
      throw new Error('scope_denied')
    }
    const check = () => {
      this.require(key, generation)
    }
    const { operationId, digest, approve } = request
    const proposal = proposalSchema.parse(
      await this.db.call(active.identity, 'decide', { operationId, digest, approve })
    )
    if (!approve) {
      return proposal
    }
    check()
    const reference = await this.ports.create(active.plugin.projectId!, proposal, check)
    return proposalSchema.parse(
      await this.db.call(active.identity, 'settle', { operationId, digest, reference })
    )
  }
  close() {
    clearInterval(this.timer)
    for (const key of this.active.keys()) {
      this.revoke(key)
    }
    this.db.close()
  }
}

export function bindWorkflows(
  options: PluginServiceOptions,
  dispatch: Dispatch,
  find: (key: string) => ValidDiscoveredPlugin | null,
  approved: (plugin: ValidDiscoveredPlugin) => boolean,
  ensure: PluginWorkerController['ensure']
) {
  return new PluginWorkflows(
    options.profileDirectory ?? options.userDataPath,
    options.workflows,
    dispatch,
    (plugin) => find(plugin.pluginKey)?.generation === plugin.generation && approved(plugin),
    async (key, event) => {
      const current = find(key)
      if (!current || !approved(current)) {
        throw new Error('stale_generation')
      }
      const handle = await ensure(current)
      if (find(key)?.generation !== current.generation || !approved(current)) {
        throw new Error('stale_generation')
      }
      await new Promise<void>((resolve, reject) => {
        handle.deliverEvent('agent.session.completed', event, (success) =>
          success ? resolve() : reject(new Error('delivery_failed'))
        )
      })
    },
    options.projectCatalog,
    ensure
  )
}
