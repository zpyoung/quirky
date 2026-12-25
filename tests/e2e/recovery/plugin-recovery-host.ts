import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, vi } from 'vitest'
import { z } from 'zod'
import { setup as setUpIssues } from '../../../plugins/issues/src/import/setup.mjs'
import { AvatarHold } from '../../../src/main/avatar/avatar-hold'
import { AvatarHeldItemsFile } from '../../../src/main/avatar/avatar-hold-persistence'
import { NeedsYouLedger, setNeedsYouLedger } from '../../../src/main/needs-you/needs-you-ledger'
import {
  bindNeedsYouPluginApprovals,
  pluginApprovalAttention
} from '../../../src/main/needs-you/sources/plugin-approval'
import { invokePluginCommand } from '../../../src/main/plugins/plugin-command-invocation'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { PluginExecutionLeaseRegistry } from '../../../src/main/plugins/plugin-execution-leases'
import {
  startPluginWorker,
  type PluginWorkerHandle
} from '../../../src/main/plugins/plugin-host-process'
import { PluginOwnerApprovalBroker } from '../../../src/main/plugins/plugin-owner-approvals'
import type { RequestScope } from '../../../src/main/plugins/plugin-requests'
import { createProviderReads } from '../../../src/main/plugins/plugin-provider-read'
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
import { NEEDS_YOU_METHODS } from '../../../src/main/runtime/rpc/methods/needs-you'
import { DESKTOP_RPC_CALLER } from '../../../src/main/runtime/rpc/rpc-caller-identity'
import { holdKeyOf } from '../../../src/shared/avatar/avatar-hold-keys'
import type { PluginCaller } from '../../../src/shared/plugins/plugin-host-protocol'
import { CountedAgentRuntime } from './counted-agent-runtime'
import { EXITED, ExitBoundaries } from './exit-boundaries'
import { RecoveryLoops } from './recovery-loops'
import {
  FOLDER_PROJECT,
  GIT_PROJECT,
  GIT_WORKTREE,
  PAIRED_DEVICE,
  PAIRED_DEVICE_SCOPES,
  recoveryCatalog,
  RecoveryProjectGrants
} from './recovery-projects'
import { readManifests, type RecoveryManifests } from './recovery-plugin-manifests'
import {
  PLUGINS,
  removeWorkerBundles,
  workerBundles,
  type PluginName
} from './recovery-worker-bundles'
import { recoveryWorkspaceFiles } from './recovery-workspace-files'

export { FOLDER_PROJECT, GIT_PROJECT, GIT_WORKTREE, PAIRED_DEVICE }

const START_TIME = Date.parse('2026-12-01T10:00:00Z')
const DESKTOP: PluginCaller = { kind: 'desktop', subject: 'owner' }

type Processes = {
  workflows: PluginWorkflows
  approvals: PluginOwnerApprovalBroker
  ledger: NeedsYouLedger
  hold: AvatarHold
  runtime: object
  jobs: PluginWorkflowStore
  plugins: Map<string, ValidDiscoveredPlugin>
  workers: Map<string, Promise<PluginWorkerHandle>>
}

/**
 * One Quirky host on a temporary profile: the packaged Issues, Pipelines, Project Resources and
 * Workstreams workers in real child processes, behind the real request broker, session and loop
 * owners, lease registry, approval broker and a headless host's Needs you ledger. Only what starts
 * an agent is replaced, by counters.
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
  readonly loops: RecoveryLoops
  readonly logs: string[] = []
  /** Every alert sent towards a paired phone, across restarts. */
  readonly alerts: unknown[] = []
  /** The commit the Git workspace is at; a test moves it. */
  headOid = 'a'.repeat(40)
  /** Answers a host call in place of the real host, keyed `<plugin key> <method or request>`. */
  readonly intercepts = new Map<string, () => unknown>()
  /** Real time a command gets, read as each worker starts. The app's own limit when absent. */
  commandLimitMs: number | undefined
  /** Every route one plugin called on another, as `<caller> <provider> <name>@<version>`. */
  readonly requested: string[] = []
  private live: Processes | null = null
  private readonly grants = new RecoveryProjectGrants(PLUGINS.map((id) => `quirky.${id}`))

  private constructor(
    readonly name: string,
    readonly profile: string,
    private readonly manifests: RecoveryManifests
  ) {
    this.agents = new CountedAgentRuntime(name, this.boundaries)
    this.loops = new RecoveryLoops(profile, this.boundaries)
  }

  static async open(name = 'host'): Promise<PluginRecoveryHost> {
    // The scheduler's own timer stays still, so a test decides when each job runs.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: START_TIME })
    vi.stubEnv('QUIRKY_PLUGIN_DEVICE_SCOPES', PAIRED_DEVICE_SCOPES)
    const bundled = await workerBundles()
    const profile = await mkdtemp(join(tmpdir(), 'quirky-recovery-'))
    const manifests = await readManifests()
    await cp(bundled, join(profile, 'plugins'), { recursive: true })
    await mkdir(join(profile, 'folders', 'notes'), { recursive: true })
    await mkdir(join(profile, 'worktrees', 'service'), { recursive: true })
    await setUpIssues({ profile, action: 'empty', approval: undefined })
    const host = new PluginRecoveryHost(name, profile, manifests)
    host.writeClock()
    host.restart()
    return host
  }

  private writeClock(): void {
    for (const id of PLUGINS) {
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
      [...this.manifests].map(([pluginKey, manifest]): [string, ValidDiscoveredPlugin] => [
        pluginKey,
        {
          pluginKey,
          manifest,
          projectId: FOLDER_PROJECT,
          projectScopes: this.grants.of(pluginKey),
          rootDir: join(this.profile, 'plugins', manifest.id),
          isDev: false,
          contentHash: null,
          consentFingerprint: pluginKey,
          generation: randomUUID()
        }
      ])
    )
    const folders = [
      { id: 'notes', name: 'Notes', folderPath: join(this.profile, 'folders', 'notes') }
    ]
    // SAFETY: the two owners below read only these members of the store.
    const store = {
      getSettings: () => this.grants.settings,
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
    const held = new AvatarHeldItemsFile(() => this.profile)
    const hold = new AvatarHold({
      hostId: 'local',
      persistence: held,
      deliver: async () => true,
      hasReceipt: () => false,
      warn: () => {}
    })
    hold.start()
    const ledger = new NeedsYouLedger({ hold, persistence: held, hostId: 'local' })
    setNeedsYouLedger(ledger)
    const needsYouRuntime = {
      dispatchMobileNotification: (alert: unknown) => {
        this.alerts.push(alert)
      },
      listProjects: () => [],
      listFolderWorkspaces: () => folders
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approval source and `needsYou.answer` read only these runtime members.
    const approvalRuntime = needsYouRuntime as never
    bindNeedsYouPluginApprovals(approvalRuntime, approvals)
    const enabled = (key: string) => this.live?.plugins.get(key) ?? null
    const options = { projectCatalog: async () => recoveryCatalog }
    const loopStarts = this.loops.restart(() => ({
      findValidPlugin: enabled,
      providers: createProviderReads({ whenReady: async () => {}, options }, enabled, (plugin) =>
        this.ensure(plugin)
      ),
      options
    }))
    const workflows = new PluginWorkflows(
      this.profile,
      undefined,
      async () => null,
      (plugin) => enabled(plugin.pluginKey)?.generation === plugin.generation,
      async () => {},
      async () => recoveryCatalog,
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
        loopStarts,
        projectWithdrawals: () => this.grants.settings.pluginProjectWithdrawals,
        fileReferences: recoveryWorkspaceFiles(this.profile),
        executionLeases: new PluginExecutionLeaseRegistry(),
        ownerApprovals: approvals,
        ownerApprovalsPort: pluginApprovalAttention(approvalRuntime, approvals)
      }
    )
    this.live = {
      workflows,
      approvals,
      ledger,
      hold,
      runtime: needsYouRuntime,
      jobs: new PluginWorkflowStore(this.profile),
      plugins,
      workers: new Map()
    }
    workflows.reconcile([...plugins.values()])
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
    this.closeNeedsYou(live)
    live.workflows.close()
    live.jobs.close()
  }

  private closeNeedsYou(live: Processes): void {
    setNeedsYouLedger(null)
    live.ledger.dispose()
    live.hold.dispose()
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
    const plugin = this.running().plugins.get(`quirky.${name}`)
    if (!plugin) {
      throw new Error(`Missing plugin ${name}`)
    }
    return plugin
  }

  /** Takes one plugin away, as disabling it does. The returned call brings it back. */
  remove(name: PluginName): () => void {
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

  /** Changes which projects one plugin may use. Its worker keeps running. */
  grant(name: PluginName, projectKeys: string[]): Promise<void> {
    const live = this.running()
    return this.grants.save(this.plugin(name), projectKeys, (plugin) => {
      live.plugins.set(plugin.pluginKey, plugin)
      live.workflows.reconcile([...live.plugins.values()])
    })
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
        invokeTimeoutMs: this.commandLimitMs,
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
        : await live.workflows.bind(plugin, scope)(method, params)
    await this.untilExited(live)
    await this.boundaries.cross(`${boundary} answered`, plugin.pluginKey)
    return value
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
    const key = `quirky.${name}`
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
    return this.running().ledger
  }

  /** The Needs you card of a Workstreams question, as a client still showing it names it. */
  questionCard(projectKey: string, correlationId: string): string {
    const holdKey = holdKeyOf({
      kind: 'plugin-approval',
      hostId: 'local',
      pluginKey: 'quirky.workstreams',
      projectKey,
      correlationId
    })
    const itemId = this.ledger.newestItemId(holdKey)
    if (!itemId) {
      throw new Error(`No card for ${correlationId}`)
    }
    return itemId
  }

  /** Answers a card through `needsYou.answer`, as the desktop or the paired phone does. */
  async answer(
    itemId: string,
    optionId: string,
    from: 'desktop' | 'phone' = 'desktop',
    text?: string
  ): Promise<unknown> {
    const method = NEEDS_YOU_METHODS.find(({ name }) => name === 'needsYou.answer')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the caller and the runtime members given above.
    const context = {
      runtime: this.running().runtime,
      ...(from === 'phone'
        ? { caller: { kind: 'paired-device', deviceId: PAIRED_DEVICE }, clientKind: 'mobile' }
        : { caller: DESKTOP_RPC_CALLER })
    } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the params match `needsYou.answer`, which a direct call does not parse.
    const params = { itemId, optionId, surface: from, ...(text ? { text } : {}) } as never
    return method?.handler(params, context, () => {})
  }

  /** The plugin's own durable folder, as `profile.directory` gives it. */
  dataDirectory(name: PluginName): string {
    return join(this.profile, 'plugin-data', `quirky.${name}`)
  }

  async close(): Promise<void> {
    const { live } = this
    this.live = null
    if (live) {
      await Promise.all([...live.workers.keys()].map((key) => this.kill(live, key)))
      this.closeNeedsYou(live)
      live.workflows.close()
      live.jobs.close()
    }
    this.loops.close()
    await rm(this.profile, { recursive: true, force: true })
    this.boundaries.assertDisarmed()
  }
}

/** Opens hosts for one test file and removes everything they made. */
export function recoveryHosts(): (name?: string) => Promise<PluginRecoveryHost> {
  const hosts: PluginRecoveryHost[] = []
  afterEach(async () => {
    try {
      await Promise.all(hosts.splice(0).map((host) => host.close()))
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })
  afterAll(async () => {
    await removeWorkerBundles()
  })
  return async (name) => {
    const host = await PluginRecoveryHost.open(name)
    hosts.push(host)
    return host
  }
}
