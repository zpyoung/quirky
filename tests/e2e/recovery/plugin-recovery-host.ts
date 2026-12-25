import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, vi } from 'vitest'
import { z } from 'zod'
import { setup as setUpIssues } from '../../../plugins/issues/src/import/setup.mjs'
import type { NeedsYouLedger } from '../../../src/main/needs-you/needs-you-ledger'
import { invokePluginCommand } from '../../../src/main/plugins/plugin-command-invocation'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { PluginExecutionLeaseRegistry } from '../../../src/main/plugins/plugin-execution-leases'
import {
  startPluginWorker,
  type PluginWorkerHandle
} from '../../../src/main/plugins/plugin-host-process'
import { PluginOwnerApprovalBroker } from '../../../src/main/plugins/plugin-owner-approvals'
import type { ProjectIdentities } from '../../../src/main/plugins/plugin-project-scopes'
import type { RequestScope } from '../../../src/main/plugins/plugin-requests'
import { sessionsOwner } from '../../../src/main/plugins/plugin-sessions-owner'
import { buildPluginWorkerSpawnSpec } from '../../../src/main/plugins/plugin-worker-spawn-spec'
import {
  jobClaim,
  operationDigest,
  PluginWorkflowStore,
  type WorkflowIdentity
} from '../../../src/main/plugins/plugin-workflow-store'
import { PluginWorkflows } from '../../../src/main/plugins/plugin-workflows'
import { workspacesOwner } from '../../../src/main/plugins/plugin-workspaces-owner'
import type { PluginCaller } from '../../../src/shared/plugins/plugin-host-protocol'
import {
  qualifiedPluginKey,
  type PluginManifest
} from '../../../src/shared/plugins/plugin-manifest'
import { CountedAgentRuntime } from './counted-agent-runtime'
import { EXITED, ExitBoundaries } from './exit-boundaries'
import {
  installWorkers,
  type PLUGINS,
  removeWorkerBundles,
  type PackedRelease
} from './plugin-worker-bundles'
import { PAIRED_DEVICE, RecoveryNeedsYou } from './recovery-needs-you'

/** A Quirky plugin by its ID, or any other plugin by its key. */
export type PluginName =
  | (typeof PLUGINS)[number]
  | 'evaluations'
  | 'ownership'
  | `${string}.${string}`

/** One `requests.send` a worker made, and how the host answered it. */
export type ObservedRequest = { consumer: string; route: string; outcome: string }

export { PAIRED_DEVICE }
export const FOLDER_PROJECT = 'folder:notes'
export const GIT_PROJECT = 'project:service'
export const GIT_WORKTREE = 'service-repo::/work/service'

const START_TIME = Date.parse('2026-12-01T10:00:00Z')
const DESKTOP: PluginCaller = { kind: 'desktop', subject: 'owner' }

const sentRequest = z.looseObject({
  pluginKey: z.string(),
  name: z.string(),
  version: z.number()
})
const requestReply = z.looseObject({ available: z.boolean(), reason: z.string().optional() })

const catalog: ProjectIdentities = {
  projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['service-repo'] }],
  repos: [{ id: 'service-repo', projectGroupId: null }],
  groups: [],
  folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
  worktrees: [{ id: GIT_WORKTREE, repoId: 'service-repo', projectId: 'service' }]
}

function pluginKeyOf(name: PluginName): string {
  return name.includes('.') ? name : `quirky.${name}`
}

type Processes = {
  workflows: PluginWorkflows
  needsYou: RecoveryNeedsYou
  jobs: PluginWorkflowStore
  plugins: Map<string, ValidDiscoveredPlugin>
  workers: Map<string, Promise<PluginWorkerHandle>>
}

/**
 * One Quirky host on a temporary profile: the packaged Issues, Pipelines and Workstreams workers in
 * real child processes, behind the real request broker, session owner, lease registry, approval
 * broker and a headless host's Needs you ledger. Only the agent runtime is replaced, by a counter.
 *
 * `worker` loss kills the child that made the call. `host` loss kills every child and discards all
 * host memory; `restart()` then rebuilds the host from the same files.
 */
const requestedRoute = z.object({ pluginKey: z.string(), name: z.string(), version: z.number() })

export class PluginRecoveryHost {
  readonly boundaries = new ExitBoundaries((loss, worker) =>
    loss === 'host' ? this.exitHost() : this.killWorker(worker)
  )
  readonly agents: CountedAgentRuntime
  readonly logs: string[] = []
  readonly requests: ObservedRequest[] = []
  /** Every alert sent towards a paired phone, across restarts. */
  readonly alerts: unknown[] = []
  private readonly grants = new Map<string, string[]>()
  /** The commit the Git workspace is at; a test moves it. */
  headOid = 'a'.repeat(40)
  /** Answers a host call in place of the real host, keyed `<plugin key> <method or request>`. */
  readonly intercepts = new Map<string, () => unknown>()
  /** Every route one plugin called on another, as `<caller> <provider> <name>@<version>`. */
  readonly requested: string[] = []
  private live: Processes | null = null

  private constructor(
    readonly name: string,
    readonly profile: string,
    private readonly manifests: Map<string, PluginManifest>
  ) {
    this.agents = new CountedAgentRuntime(name, this.boundaries)
  }

  /** Runs the workers in this checkout, or only the given packed releases. */
  static async open(
    name = 'host',
    releases?: readonly PackedRelease[]
  ): Promise<PluginRecoveryHost> {
    // The scheduler's own timer stays still, so a test decides when each job runs.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: START_TIME })
    vi.stubEnv(
      'QUIRKY_PLUGIN_DEVICE_SCOPES',
      JSON.stringify({
        [PAIRED_DEVICE]: {
          'quirky.pipelines': [GIT_PROJECT],
          'quirky.workstreams': [GIT_PROJECT]
        }
      })
    )
    const profile = await mkdtemp(join(tmpdir(), 'quirky-recovery-'))
    const installed = await installWorkers(join(profile, 'plugins'), releases)
    const manifests = new Map(
      installed.map((manifest) => [qualifiedPluginKey(manifest), manifest] as const)
    )
    await mkdir(join(profile, 'folders', 'notes'), { recursive: true })
    if (manifests.has('quirky.issues')) {
      await setUpIssues({ profile, action: 'empty', approval: undefined })
    }
    const host = new PluginRecoveryHost(name, profile, manifests)
    host.writeClock()
    host.restart()
    return host
  }

  private writeClock(): void {
    for (const { id } of this.manifests.values()) {
      writeFileSync(join(this.profile, 'plugins', id, 'clock'), String(Date.now()))
    }
  }

  advance(ms: number): void {
    vi.setSystemTime(Date.now() + ms)
    this.writeClock()
  }

  /** Starts a new host process on whatever the last one left on disk. */
  restart(): void {
    if (this.live) {
      this.exitHost()
    }
    const plugins = new Map(
      [...this.manifests.keys()].flatMap((key): [string, ValidDiscoveredPlugin][] => {
        const plugin = this.discover(key)
        return plugin ? [[key, plugin]] : []
      })
    )
    const folders = [
      { id: 'notes', name: 'Notes', folderPath: join(this.profile, 'folders', 'notes') }
    ]
    // SAFETY: the two owners below read only these members of the store.
    const store = {
      getSettings: () => ({ disabledTuiAgents: [] }),
      getFolderWorkspaces: () => folders,
      getAllWorktreeMeta: () => ({}),
      getWorkspaceSession: () => ({ tabsByWorktree: {} })
    } as never
    // SAFETY: agent calls use the counted runtime. This host serves no repos, so none gets a worktree.
    const runtime = {
      showTerminalWorkspaceLaunchScope: async () => ({}),
      listRepos: () => []
    } as never
    const approvals = new PluginOwnerApprovalBroker()
    const needsYou = new RecoveryNeedsYou(this.profile, folders, approvals, (alert) =>
      this.alerts.push(alert)
    )
    const workflows = new PluginWorkflows(
      this.profile,
      undefined,
      async () => null,
      (plugin) => this.live?.plugins.get(plugin.pluginKey)?.generation === plugin.generation,
      async () => {},
      async () => catalog,
      (plugin) => this.ensure(plugin),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        readState: async ({ workspaceId }) =>
          workspaceId.startsWith('folder:')
            ? { state: 'folder', activeSessions: 0 }
            : {
                state: 'git',
                headOid: this.headOid,
                dirty: false,
                dirtyPaths: [],
                branch: 'feature',
                activeSessions: 0
              },
        run: async () => {
          throw new Error('No fixture runs a gate command')
        }
      },
      undefined,
      {
        workspaces: workspacesOwner(store, runtime, this.profile),
        sessions: sessionsOwner(store, runtime, this.profile, this.agents),
        executionLeases: new PluginExecutionLeaseRegistry(),
        ownerApprovals: approvals,
        ownerApprovalsPort: needsYou.port
      }
    )
    this.live = {
      workflows,
      needsYou,
      jobs: new PluginWorkflowStore(this.profile),
      plugins,
      workers: new Map()
    }
    workflows.reconcile([...plugins.values()])
  }

  /** What discovery offers the host: nothing for a removed plugin or one with no project. */
  private discover(pluginKey: string): ValidDiscoveredPlugin | null {
    const manifest = this.manifests.get(pluginKey)
    const projectScopes = this.grants.get(pluginKey) ?? [FOLDER_PROJECT, GIT_PROJECT]
    if (!manifest || projectScopes.length === 0) {
      return null
    }
    return {
      pluginKey,
      manifest,
      projectId: FOLDER_PROJECT,
      projectScopes,
      rootDir: join(this.profile, 'plugins', manifest.id),
      isDev: false,
      contentHash: null,
      consentFingerprint: pluginKey,
      generation: randomUUID()
    }
  }

  /** The owner changes which projects a plugin may use. None revokes it. */
  async grant(name: PluginName, projectScopes: string[]): Promise<void> {
    const key = pluginKeyOf(name)
    this.grants.set(key, projectScopes)
    await this.republish(key)
  }

  /** The owner uninstalls a plugin. Its stored records stay, as they do in the app. */
  async remove(name: PluginName): Promise<void> {
    const key = pluginKeyOf(name)
    this.manifests.delete(key)
    await this.republish(key)
  }

  private async republish(key: string): Promise<void> {
    const live = this.running()
    const plugin = this.discover(key)
    if (plugin) {
      live.plugins.set(key, plugin)
    } else {
      live.plugins.delete(key)
    }
    live.workflows.reconcile([...live.plugins.values()])
    await this.kill(live, key)
  }

  private exitHost(): void {
    const { live } = this
    if (!live) {
      return
    }
    this.live = null
    for (const key of live.workers.keys()) {
      void this.kill(live, key)
    }
    live.needsYou.close()
    live.workflows.close()
    live.jobs.close()
  }

  private async kill(live: Processes, key: string): Promise<void> {
    const starting = live.workers.get(key)
    live.workers.delete(key)
    const handle = await starting?.catch(() => null)
    if (handle) {
      handle.kill()
      await new Promise<void>((done) => handle.onExit(() => done()))
    }
  }

  killWorker(key: string | undefined): void {
    if (!key || !this.live) {
      throw new Error('No worker made this call')
    }
    void this.kill(this.live, key)
  }

  private running(): Processes {
    if (!this.live) {
      throw new Error(`Host ${this.name} is not running`)
    }
    return this.live
  }

  plugin(name: PluginName): ValidDiscoveredPlugin {
    const plugin = this.running().plugins.get(pluginKeyOf(name))
    if (!plugin) {
      throw new Error(`Missing plugin ${name}`)
    }
    return plugin
  }

  /** Takes one plugin away, as disabling it does. The returned call brings it back. */
  disable(name: PluginName): () => void {
    const live = this.running()
    const plugin = this.plugin(name)
    live.plugins.delete(plugin.pluginKey)
    void this.kill(live, plugin.pluginKey)
    live.workflows.reconcile([...live.plugins.values()])
    return () => {
      live.plugins.set(plugin.pluginKey, plugin)
      live.workflows.reconcile([...live.plugins.values()])
    }
  }

  private ensure(plugin: ValidDiscoveredPlugin): Promise<PluginWorkerHandle> {
    const live = this.running()
    let worker = live.workers.get(plugin.pluginKey)
    if (!worker) {
      worker = startPluginWorker({
        ...buildPluginWorkerSpawnSpec(
          plugin,
          plugin.manifest.capabilities.map(({ kind }) => kind)
        ),
        pluginId: plugin.pluginKey,
        entryPath: join(this.profile, 'plugins', 'host.cjs'),
        log: (level, line) => this.logs.push(`${plugin.pluginKey} ${level}: ${line}`),
        executeHostCall: async (method, params, scope) => {
          try {
            return { ok: true, value: await this.hostCall(live, plugin, method, params, scope) }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            return { ok: false, code: 'action_failed', error: message }
          }
        }
      })
      live.workers.set(plugin.pluginKey, worker)
    }
    return worker
  }

  private async hostCall(
    live: Processes,
    plugin: ValidDiscoveredPlugin,
    method: string,
    params: unknown,
    scope?: RequestScope
  ): Promise<unknown> {
    const route =
      method === 'requests.send' && params && typeof params === 'object' && 'name' in params
        ? `${method} ${params.name}`
        : method
    const boundary = `${plugin.pluginKey} ${route}`
    const called = requestedRoute.safeParse(params)
    if (method === 'requests.send' && called.success) {
      const { pluginKey, name, version } = called.data
      this.requested.push(`${plugin.pluginKey} ${pluginKey} ${name}@${version}`)
    }
    await this.untilExited(live)
    await this.boundaries.cross(`${boundary} requested`, plugin.pluginKey)
    const intercept = this.intercepts.get(boundary)
    const value = intercept
      ? intercept()
      : method.startsWith('jobs.')
        ? live.jobs.run(this.jobIdentity(plugin), method, params)
        : await this.observed(plugin, method, params, () =>
            live.workflows.bind(plugin, scope)(method, params)
          )
    await this.untilExited(live)
    await this.boundaries.cross(`${boundary} answered`, plugin.pluginKey)
    return value
  }

  private async observed(
    plugin: ValidDiscoveredPlugin,
    method: string,
    params: unknown,
    call: () => Promise<unknown>
  ): Promise<unknown> {
    if (method !== 'requests.send') {
      return call()
    }
    const { pluginKey, name, version } = sentRequest.parse(params)
    const request = { consumer: plugin.pluginKey, route: `${pluginKey} ${name}@${version}` }
    try {
      const value = await call()
      const { available, reason } = requestReply.parse(value)
      this.requests.push({ ...request, outcome: available ? 'answered' : (reason ?? 'unknown') })
      return value
    } catch (error) {
      const outcome = error instanceof Error ? error.message : String(error)
      this.requests.push({ ...request, outcome })
      throw error
    }
  }

  /** Work already running in an exited host stops here instead of finishing after its restart. */
  private async untilExited(live: Processes): Promise<void> {
    if (this.live !== live) {
      await EXITED
    }
  }

  private jobIdentity(plugin: ValidDiscoveredPlugin): WorkflowIdentity {
    const guard = new Int32Array(new SharedArrayBuffer(4))
    Atomics.store(guard, 0, 1)
    return {
      scope: operationDigest(['installed', plugin.pluginKey, plugin.projectId]),
      pluginKey: plugin.pluginKey,
      projectId: FOLDER_PROJECT,
      generation: plugin.generation ?? '',
      launchLimit: 0,
      guard,
      schema: 1,
      handlers: plugin.manifest.contributes.jobs ?? []
    }
  }

  /** Runs a plugin command the way the app, the CLI or a paired client does. */
  invoke(
    name: PluginName,
    commandId: string,
    args: unknown,
    caller: PluginCaller = DESKTOP
  ): Promise<unknown> {
    const live = this.running()
    const key = pluginKeyOf(name)
    return invokePluginCommand(
      { ensure: (plugin) => this.ensure(plugin) },
      () => live.plugins.get(key) ?? null,
      key,
      commandId,
      args,
      caller
    )
  }

  /** Sends one plugin's declared request to another, through the host's broker. */
  async request(
    from: PluginName,
    params: {
      pluginKey: string
      name: string
      version: number
      projectKey: string
      input: unknown
    }
  ): Promise<unknown> {
    const reply = await this.hostCall(this.running(), this.plugin(from), 'requests.send', params)
    const { result } = z.object({ available: z.literal(true), result: z.unknown() }).parse(reply)
    return result
  }

  /** What the host tells one plugin about another's route. */
  available(
    from: PluginName,
    query: { pluginKey: string; name: string; version: number; projectKey: string }
  ): Promise<unknown> {
    return this.hostCall(this.running(), this.plugin(from), 'availability.check', query)
  }

  /** Runs the plugin's background job once if it is due, as `PluginWorkflows.advance` does. */
  async runJob(name: PluginName): Promise<boolean> {
    const { jobs } = this.running()
    const plugin = this.plugin(name)
    const identity = this.jobIdentity(plugin)
    const [job] = plugin.manifest.contributes.jobs ?? []
    if (!job) {
      throw new Error(`${name} has no job`)
    }
    jobs.run(identity, 'jobs.enqueue', {
      operationId: `activate:${operationDigest([job.id, job.version])}`,
      handler: job.id,
      version: job.version,
      checkpoint: null,
      dueAt: 0
    })
    const claimed = jobClaim.parse(jobs.run(identity, 'claim', {}))
    if (!claimed) {
      return false
    }
    const live = this.running()
    await invokePluginCommand(
      { ensure: (target) => this.ensure(target) },
      () => live.plugins.get(plugin.pluginKey) ?? null,
      plugin.pluginKey,
      job.command,
      claimed,
      { kind: 'job', subject: claimed.job.jobId }
    )
    return true
  }

  get ledger(): NeedsYouLedger {
    return this.running().needsYou.ledger
  }

  /** The Needs you card of a Workstreams question. */
  questionCard(projectKey: string, correlationId: string): string {
    return this.running().needsYou.questionCard(projectKey, correlationId)
  }

  /** Answers a card through `needsYou.answer`, as the desktop or the paired phone does. */
  answer(
    itemId: string,
    optionId: string,
    from?: 'desktop' | 'phone',
    text?: string
  ): Promise<unknown> {
    return this.running().needsYou.answer(itemId, optionId, from, text)
  }

  /** The plugin's own durable folder, as `profile.directory` gives it. */
  dataDirectory(name: PluginName): string {
    return join(this.profile, 'plugin-data', pluginKeyOf(name))
  }

  async close(): Promise<void> {
    const { live } = this
    this.live = null
    if (live) {
      await Promise.all([...live.workers.keys()].map((key) => this.kill(live, key)))
      live.needsYou.close()
      live.workflows.close()
      live.jobs.close()
    }
    // The host may still be finishing a file its worker asked for.
    await rm(this.profile, { recursive: true, force: true, maxRetries: 5 })
    this.boundaries.assertDisarmed()
  }
}

/** Opens hosts for one test file and removes everything they made. */
export function recoveryHosts(): typeof PluginRecoveryHost.open {
  const hosts: PluginRecoveryHost[] = []
  afterEach(async () => {
    try {
      await Promise.all(hosts.splice(0).map((host) => host.close()))
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })
  afterAll(removeWorkerBundles)
  return async (name, releases) => {
    const host = await PluginRecoveryHost.open(name, releases)
    hosts.push(host)
    return host
  }
}
