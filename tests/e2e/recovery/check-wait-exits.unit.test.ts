import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { ObservedCheck } from '../../../src/main/plugins/plugin-check-identity'
import type { CheckRunsPort } from '../../../src/main/plugins/plugin-check-reconciler'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { jobClaim } from '../../../src/main/plugins/plugin-workflow-store'
import { PluginWorkflows } from '../../../src/main/plugins/plugin-workflows'
import { checkStatusResult } from '../../../src/shared/plugins/plugin-check-contract'
import { pluginManifestSchema } from '../../../src/shared/plugins/plugin-manifest'
import { ExitBoundaries } from './exit-boundaries'
import { recordObservation } from './recovery-observation'

const bundle = vi.hoisted(() => ({ entry: '' }))
// Tests run from source, so the store's thread needs its built entry. Only its path changes.
vi.mock('../../../src/main/worker-thread-entry-path', () => ({
  currentWorkerEntryLayout: () => ({}),
  resolveWorkerThreadEntryPath: () => bundle.entry
}))

const PROJECT = 'project:service'
const HEAD = 'a'.repeat(40)
const WAIT = { projectKey: PROJECT, operationId: 'task-1', occurrence: 'verify', attempt: 1 }
const TASK = { id: 'task-1', generation: 1 }
const directories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-recovery-checks-'))
  directories.push(directory)
  return directory
}

beforeAll(async () => {
  bundle.entry = join(await temporaryDirectory(), 'plugin-workflow-entry.cjs')
  await build({
    entryPoints: [resolve('src/main/plugins/plugin-workflow-entry.ts')],
    outfile: bundle.entry,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})
afterEach(() => vi.useRealTimers())
afterAll(() => Promise.all(directories.map((path) => rm(path, { recursive: true, force: true }))))

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'checks',
  publisher: 'lab',
  name: 'Checks',
  version: '1.0.0',
  engines: { quirky: '>=2.0.0' },
  pluginApi: 2,
  main: 'worker.mjs',
  requires: {
    commands: 1,
    jobs: 1,
    'jobs.waits': 1,
    checks: 1,
    projects: 1,
    pullRequests: 1,
    invocation: 1
  },
  capabilities: [{ kind: 'jobs:own' }, { kind: 'projects:read' }, { kind: 'pullRequests:read' }],
  contributes: {
    commands: [{ id: 'verify', title: 'Verify' }],
    jobs: [{ id: 'verify', version: 1, command: 'verify' }]
  }
})

/** A host with no window: the real scheduler and job store, and a provider that can only be read. */
class CheckHost {
  readonly boundaries = new ExitBoundaries(() => this.exit())
  readonly applied: string[] = []
  job: ObservedCheck = {
    id: '71',
    name: 'verify',
    attempt: 1,
    revision: HEAD,
    status: 'passed',
    reason: null
  }
  published = HEAD
  handlerRuns = 0
  agentRequests = 0
  private live: { workflows: PluginWorkflows; plugin: ValidDiscoveredPlugin } | null = null

  constructor(private readonly directory: string) {}

  private readonly port: CheckRunsPort = {
    readWorkspace: async () => {
      await this.boundaries.cross('workspace read')
      return { state: 'git', head: HEAD, clean: true, published: this.published }
    },
    findCheck: async (repoId) => ({
      state: 'found',
      run: {
        repoId,
        provider: 'github-actions',
        repository: 'github.com/acme/service',
        runId: '900'
      },
      seen: this.job
    }),
    readRun: async () => {
      await this.boundaries.cross('run read')
      return { state: 'read', checks: [this.job] }
    }
  }

  start(): void {
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'lab.checks',
      manifest,
      projectId: PROJECT,
      projectScopes: [PROJECT],
      rootDir: this.directory,
      isDev: false,
      contentHash: null,
      consentFingerprint: 'lab.checks',
      generation: randomUUID()
    }
    const agent = async () => {
      this.agentRequests += 1
      return { session: 'unexpected' }
    }
    const workflows = new PluginWorkflows(
      this.directory,
      { completed: () => [], inspect: agent, start: agent, message: agent },
      async (_key, _command, claim) => {
        this.handlerRuns += 1
        await this.verify(workflows.bind(plugin), claim)
      },
      (candidate) => this.live?.plugin.generation === candidate.generation,
      async () => {},
      async () => ({
        projects: [{ id: 'service', displayName: 'Service', sourceRepoIds: ['repo-1'] }],
        groups: [],
        folders: [],
        repos: [{ id: 'repo-1', projectGroupId: null }],
        worktrees: [{ id: 'tree-1', repoId: 'repo-1', projectId: 'service' }]
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      this.port
    )
    this.live = { workflows, plugin }
    workflows.reconcile([plugin])
  }

  private async verify(call: ReturnType<PluginWorkflows['bind']>, claim: unknown): Promise<void> {
    const claimed = jobClaim.parse(claim)
    if (!claimed) {
      throw new Error('Expected a claimed job')
    }
    const { lease, wake } = claimed
    if (!wake) {
      await call('checks.wait', {
        lease,
        checkpoint: { step: 'waiting' },
        wait: WAIT,
        task: TASK,
        workspaceId: 'worktree:tree-1',
        check: 'verify',
        revision: HEAD,
        budget: { expiresAt: Date.now() + 3_600_000, reads: 20 }
      })
      return
    }
    await this.boundaries.cross('wake received')
    const occurrence = JSON.stringify(wake.key)
    if (!this.applied.includes(occurrence)) {
      this.applied.push(occurrence)
    }
    await call('jobs.checkpoint', { lease, checkpoint: { step: 'applied' }, status: 'done' })
  }

  call(method: string, input: unknown): Promise<unknown> {
    if (!this.live) {
      throw new Error('The host is not running')
    }
    return this.live.workflows.bind(this.live.plugin)(method, input)
  }

  enqueue(): Promise<unknown> {
    return this.call('jobs.enqueue', {
      handler: 'verify',
      version: 1,
      operationId: 'task-1',
      checkpoint: null,
      dueAt: 0
    })
  }

  async status() {
    return checkStatusResult.parse(await this.call('checks.status', WAIT))
  }

  /** Each status answer comes back only after whatever the store was asked before it. */
  async ticks(count: number): Promise<void> {
    for (let tick = 0; tick < count; tick += 1) {
      vi.advanceTimersByTime(2_000)
      for (let step = 0; step < 6; step += 1) {
        await this.status()
      }
    }
  }

  exit(): void {
    this.live?.workflows.close()
    this.live = null
  }
}

async function parkedHost(): Promise<CheckHost> {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const host = new CheckHost(await temporaryDirectory())
  host.start()
  await host.enqueue()
  vi.advanceTimersByTime(2_000)
  await vi.waitFor(async () => expect((await host.status())?.state).toBe('following'))
  return host
}

it.each([
  { point: 'before the evidence is saved', boundary: 'run read', handlerRuns: 2 },
  { point: 'between evidence and wake', boundary: 'workspace read', handlerRuns: 2 },
  { point: 'after the wake, before the checkpoint', boundary: 'wake received', handlerRuns: 3 }
])(
  'applies one CI result once after a host exit $point',
  async ({ point, boundary, handlerRuns }) => {
    const host = await parkedHost()
    const exited = host.boundaries.arm(boundary, 'host')
    host.ticks(4).catch(() => {})
    await exited
    host.start()
    await host.ticks(6)
    host.exit()
    host.start()
    await host.ticks(4)
    host.exit()

    expect(host).toMatchObject({ handlerRuns, agentRequests: 0 })
    expect(host.applied).toHaveLength(1)
    recordObservation({
      request: 'plugin check wait',
      owner: 'plugin project store',
      exit: point,
      lost: 'host',
      outcome: 'the result is applied once',
      counters: { launchRequests: host.agentRequests }
    })
  }
)

it('drops a late pass when the branch was force-pushed while the host was off', async () => {
  const host = await parkedHost()
  const exited = host.boundaries.arm('workspace read', 'host')
  host.ticks(4).catch(() => {})
  await exited
  host.published = 'b'.repeat(40)
  host.start()
  await host.ticks(6)
  expect(await host.status()).toMatchObject({
    state: 'closed',
    reason: 'published_revision_changed'
  })
  host.exit()
  expect(host.applied).toEqual([])
})

it('runs nothing while the check is pending or the task is paused', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const host = new CheckHost(await temporaryDirectory())
  host.job = { ...host.job, status: 'pending' }
  host.start()
  await host.enqueue()
  await host.ticks(10)
  await host.call('checks.control', { projectKey: PROJECT, task: TASK, state: 'paused' })
  host.job = { ...host.job, status: 'passed' }
  host.exit()
  host.start()
  await host.ticks(10)
  expect(await host.status()).toMatchObject({ state: 'following', reason: 'paused' })
  host.exit()
  expect(host).toMatchObject({ handlerRuns: 1, agentRequests: 0, applied: [] })
  expect(host.boundaries.trace.filter((step) => step === 'run read')).toHaveLength(1)
})
