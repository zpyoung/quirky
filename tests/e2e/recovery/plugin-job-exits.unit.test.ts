import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { EffectNotStartedError } from '../../../src/main/plugins/plugin-job-effects'
import { jobClaim } from '../../../src/main/plugins/plugin-workflow-store'
import { PluginWorkflows } from '../../../src/main/plugins/plugin-workflows'
import type { JobWake } from '../../../src/shared/plugins/plugin-job-contract'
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
const directories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-recovery-jobs-'))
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
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})
afterAll(() => Promise.all(directories.map((path) => rm(path, { recursive: true, force: true }))))

/** One plugin with one scheduled review, on the real scheduler and job store. */
class JobHost {
  readonly boundaries = new ExitBoundaries(() => this.exit())
  launchRequests = 0
  sessionsStarted = 0
  refusal: Error | null = null
  private live: { workflows: PluginWorkflows; plugin: ValidDiscoveredPlugin } | null = null
  private finishAttempt: (outcome: string) => void = () => {}

  constructor(
    private readonly directory: string,
    private readonly manifest: ValidDiscoveredPlugin['manifest']
  ) {}

  start(): void {
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'lab.follow-ups',
      manifest: this.manifest,
      projectId: PROJECT,
      projectScopes: [PROJECT],
      rootDir: this.directory,
      isDev: false,
      contentHash: null,
      consentFingerprint: 'lab.follow-ups',
      generation: randomUUID()
    }
    const workflows = new PluginWorkflows(
      this.directory,
      {
        completed: () => [],
        inspect: async () => ({ state: 'running' }),
        message: async () => ({ ok: true }),
        start: async () => {
          this.launchRequests += 1
          await this.boundaries.cross('agent start requested')
          const { refusal } = this
          this.refusal = null
          if (refusal) {
            throw refusal
          }
          this.sessionsStarted += 1
          const session = `session-${this.sessionsStarted}`
          await this.boundaries.cross('agent start performed')
          return { session }
        }
      },
      async (_key, _command, claim) => {
        const { finishAttempt } = this
        await this.review(workflows.bind(plugin), claim).then(
          () => finishAttempt('done'),
          (error: unknown) => finishAttempt(error instanceof Error ? error.message : 'failed')
        )
      },
      (candidate) => this.live?.plugin.generation === candidate.generation,
      async () => {}
    )
    this.live = { workflows, plugin }
    workflows.reconcile([plugin])
  }

  /** The order `examples/plugins/follow-ups` uses: start the agent, then save the job. */
  private async review(call: ReturnType<PluginWorkflows['bind']>, claim: unknown): Promise<void> {
    const claimed = jobClaim.parse(claim)
    if (!claimed) {
      throw new Error('Expected a claimed job')
    }
    await this.boundaries.cross('agents.start requested')
    const review = await call('agents.start', {
      projectKey: PROJECT,
      lease: claimed.lease,
      operationId: 'review-1',
      source: 'session-0',
      prompt: 'Review the completed session.'
    })
    await this.boundaries.cross('agents.start answered')
    await call('jobs.checkpoint', { lease: claimed.lease, checkpoint: { review }, status: 'done' })
  }

  async enqueue(): Promise<void> {
    if (!this.live) {
      throw new Error('The host is not running')
    }
    await this.live.workflows.bind(this.live.plugin)('jobs.enqueue', {
      handler: 'review',
      version: 1,
      operationId: 'review-1',
      checkpoint: null,
      dueAt: 0
    })
  }

  /** One scheduler tick; resolves with how the claimed job ended. */
  tick(): Promise<string> {
    return new Promise((finish) => {
      this.finishAttempt = finish
      vi.advanceTimersByTime(2_000)
    })
  }

  exit(): void {
    this.live?.workflows.close()
    this.live = null
  }
}

async function jobHost(): Promise<JobHost> {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  // Room for more launches, so the plugin's launch limit cannot be what stops a second one.
  vi.stubEnv('QUIRKY_PLUGIN_LAUNCH_LIMIT', '5')
  const text = await readFile(resolve('examples/plugins/follow-ups/quirky-plugin.json'), 'utf8')
  const manifest = pluginManifestSchema.parse(
    JSON.parse(text.replace('__FIRST_V2_HOST__', '2.0.0'))
  )
  const host = new JobHost(await temporaryDirectory(), manifest)
  host.start()
  await host.enqueue()
  return host
}

const JOB_EXITS = [
  {
    point: 'before intent',
    boundary: 'agents.start requested',
    retry: 'done',
    launchRequests: 1,
    sessionsStarted: 1,
    outcome: 'retry starts one session'
  },
  {
    point: 'after intent',
    boundary: 'agent start requested',
    retry: 'outcome_unknown',
    launchRequests: 1,
    sessionsStarted: 0,
    outcome: 'held as unknown, nothing started'
  },
  {
    point: 'after the side effect',
    boundary: 'agent start performed',
    retry: 'outcome_unknown',
    launchRequests: 1,
    sessionsStarted: 1,
    outcome: 'held as unknown, one session runs'
  },
  {
    point: 'before acknowledgement',
    boundary: 'agents.start answered',
    retry: 'done',
    launchRequests: 1,
    sessionsStarted: 1,
    outcome: 'retry reuses the recorded session'
  }
] as const

it.each(JOB_EXITS)(
  'starts no second agent for a job after a host exit $point',
  async ({ point, boundary, retry, launchRequests, sessionsStarted, outcome }) => {
    const host = await jobHost()
    const exited = host.boundaries.arm(boundary, 'host')
    void host.tick()
    await exited
    host.start()

    expect(await host.tick()).toBe(retry)
    if (retry === 'outcome_unknown') {
      host.exit()
      host.start()
      expect(await host.tick()).toBe(retry)
    }
    host.exit()
    expect(host).toMatchObject({ launchRequests, sessionsStarted })
    recordObservation({
      request: 'plugin job',
      owner: 'plugin project store',
      exit: point,
      lost: 'host',
      outcome,
      counters: { launchRequests, sessionsStarted }
    })
  }
)

it.each([
  {
    proof: 'that nothing started',
    refusal: new EffectNotStartedError(new Error('scope_denied')),
    failure: 'scope_denied',
    retry: 'done',
    sessionsStarted: 1
  },
  {
    proof: 'of nothing',
    refusal: new Error('provider_lost'),
    failure: 'provider_lost',
    retry: 'outcome_unknown',
    sessionsStarted: 0
  }
])(
  'retries a job start that failed with proof $proof as $retry',
  async ({ refusal, failure, retry, sessionsStarted }) => {
    const host = await jobHost()
    host.refusal = refusal
    expect(await host.tick()).toBe(failure)
    host.exit()
    host.start()
    expect(await host.tick()).toBe(retry)
    host.exit()
    expect(host.sessionsStarted).toBe(sessionsStarted)
  }
)

const RESULT = { projectKey: PROJECT, operationId: 'child-1', occurrence: 'done', attempt: 1 }
const RESULT_SIGNAL = { name: 'child.result', version: 1 }

const WAITING_MANIFEST = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'waits',
  publisher: 'lab',
  name: 'Waits',
  version: '1.0.0',
  engines: { quirky: '>=2.0.0' },
  pluginApi: 2,
  main: 'worker.mjs',
  requires: { commands: 1, jobs: 1, 'jobs.waits': 1, projects: 1 },
  capabilities: [{ kind: 'jobs:own' }, { kind: 'projects:read' }],
  contributes: {
    commands: [{ id: 'resume', title: 'Resume' }],
    jobs: [{ id: 'resume', version: 1, command: 'resume' }]
  }
})

/**
 * A job that parks for one result, on the real scheduler and job store. `applied` is the engine's
 * own record: it outlives the host, so it commits the occurrence before the checkpoint.
 */
class WaitHost {
  readonly boundaries = new ExitBoundaries(() => this.exit())
  readonly applied: string[] = []
  readonly wakes: JobWake[] = []
  invocations = 0
  deadline: number | undefined
  private live: { workflows: PluginWorkflows; plugin: ValidDiscoveredPlugin } | null = null
  private attempt = Promise.resolve()

  constructor(private readonly directory: string) {}

  start(): void {
    const plugin: ValidDiscoveredPlugin = {
      pluginKey: 'lab.waits',
      manifest: WAITING_MANIFEST,
      projectId: PROJECT,
      projectScopes: [PROJECT],
      rootDir: this.directory,
      isDev: false,
      contentHash: null,
      consentFingerprint: 'lab.waits',
      generation: randomUUID()
    }
    const workflows = new PluginWorkflows(
      this.directory,
      undefined,
      (_key, _command, claim) => {
        this.invocations += 1
        this.attempt = this.resume(workflows.bind(plugin), claim)
        return this.attempt
      },
      (candidate) => this.live?.plugin.generation === candidate.generation,
      async () => {}
    )
    this.live = { workflows, plugin }
    workflows.reconcile([plugin])
  }

  private async resume(call: ReturnType<PluginWorkflows['bind']>, claim: unknown): Promise<void> {
    const claimed = jobClaim.parse(claim)
    if (!claimed) {
      throw new Error('Expected a claimed job')
    }
    const { lease, wake } = claimed
    if (!wake) {
      await this.boundaries.cross('jobs.wait requested')
      await call('jobs.wait', {
        lease,
        checkpoint: { step: 'waiting' },
        wait: { ...RESULT, signal: RESULT_SIGNAL, deadline: this.deadline }
      })
      await this.boundaries.cross('jobs.wait answered')
      return
    }
    this.wakes.push(wake)
    // The store delivers; only the engine moves the job on.
    expect(claimed.job.checkpoint).toEqual({ step: 'waiting' })
    await this.boundaries.cross('wake received')
    const occurrence = JSON.stringify(wake.key)
    if (!this.applied.includes(occurrence)) {
      this.applied.push(occurrence)
    }
    await this.boundaries.cross('engine applied')
    await call('jobs.checkpoint', { lease, checkpoint: { step: 'applied' }, status: 'done' })
    await this.boundaries.cross('jobs.checkpoint answered')
  }

  private host() {
    if (!this.live) {
      throw new Error('The host is not running')
    }
    return this.live.workflows.bind(this.live.plugin)
  }

  /** Replaying the enqueue also answers only after whatever the store was asked before it. */
  job(): Promise<unknown> {
    return this.host()('jobs.enqueue', {
      handler: 'resume',
      version: 1,
      operationId: 'engine-1',
      checkpoint: null,
      dueAt: 0
    })
  }

  async signal(): Promise<void> {
    await this.boundaries.cross('jobs.signal requested')
    await this.host()('jobs.signal', { ...RESULT, signal: RESULT_SIGNAL, payload: { ok: true } })
    await this.boundaries.cross('jobs.signal answered')
  }

  /** One scheduler tick; false when nothing was due. */
  async tick(): Promise<boolean> {
    const before = this.invocations
    vi.advanceTimersByTime(2_000)
    await this.job()
    if (this.invocations === before) {
      return false
    }
    await this.attempt
    await this.job()
    return true
  }

  async drain(): Promise<void> {
    while (await this.tick()) {
      // Each tick claims at most one job.
    }
  }

  /** Reconciles to no plugins, as turning the plugin off does. */
  disable(): void {
    this.live?.workflows.reconcile([])
  }

  enable(): void {
    if (this.live) {
      this.live.workflows.reconcile([this.live.plugin])
    }
  }

  exit(): void {
    this.live?.workflows.close()
    this.live = null
  }
}

async function waitHost(): Promise<WaitHost> {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const host = new WaitHost(await temporaryDirectory())
  host.start()
  await host.job()
  return host
}

const WAIT_EXITS = [
  { point: 'before the wait commits', boundary: 'jobs.wait requested', wakes: 1 },
  { point: 'after the wait commits', boundary: 'jobs.wait answered', wakes: 1 },
  { point: 'before the signal commits', boundary: 'jobs.signal requested', wakes: 1 },
  { point: 'after the signal commits', boundary: 'jobs.signal answered', wakes: 1 },
  { point: 'after the wake, before the engine applies it', boundary: 'wake received', wakes: 2 },
  {
    point: 'after the engine applies, before the checkpoint',
    boundary: 'engine applied',
    wakes: 2
  },
  { point: 'after the checkpoint', boundary: 'jobs.checkpoint answered', wakes: 1 }
] as const

it.each(WAIT_EXITS)(
  'applies a signalled result once after a host exit $point',
  async ({ point, boundary, wakes }) => {
    const host = await waitHost()
    const exited = host.boundaries.arm(boundary, 'host')
    // A call still waiting on the exited host is rejected, as the client does when it closes.
    void (async () => {
      await host.tick()
      await host.signal()
      await host.tick()
    })().catch((error: unknown) => expect(error).toEqual(new Error('outcome_unknown')))
    await exited
    host.start()
    // The sender saw no final answer it can rely on, so it sends the same value again.
    await host.signal()
    await host.drain()
    host.exit()

    expect(host.applied).toEqual([JSON.stringify(RESULT)])
    expect(host.wakes).toHaveLength(wakes)
    expect(new Set(host.wakes.map((wake) => JSON.stringify(wake))).size).toBe(1)
    recordObservation({
      request: 'plugin job wait',
      owner: 'plugin project store',
      exit: point,
      lost: 'host',
      outcome: wakes === 1 ? 'one wake, applied once' : 'same wake redelivered, applied once',
      counters: {}
    })
  }
)

it('keeps a parked job idle across a restart', async () => {
  const host = await waitHost()
  await host.tick()
  host.exit()
  host.start()
  for (let tick = 0; tick < 3; tick += 1) {
    await host.tick()
  }
  expect(host.invocations).toBe(1)
  expect(await host.job()).toMatchObject({ status: 'paused', attempts: 0 })
  host.exit()
})

it('wakes once for an early signal despite a second delivery, a new generation and a deadline', async () => {
  const host = await waitHost()
  await host.signal()
  host.exit()
  // The deadline has passed by the time the job registers, and the signal was received before it.
  await new Promise((resolve) => setTimeout(resolve, 5))
  host.deadline = Date.now()
  host.start()
  await host.tick()
  await host.signal()
  host.exit()
  host.start()
  await host.drain()
  await host.signal()
  await host.drain()
  host.exit()

  expect(host.wakes).toEqual([expect.objectContaining({ kind: 'signal', key: RESULT })])
  expect(host.applied).toHaveLength(1)
})

it('fires no deadline while the plugin is off, and one after it returns', async () => {
  const host = await waitHost()
  host.deadline = 0
  await host.tick()
  host.disable()
  vi.advanceTimersByTime(10_000)
  expect(host.invocations).toBe(1)
  host.enable()
  await host.drain()
  host.exit()

  expect(host.wakes).toEqual([{ kind: 'timeout', key: RESULT, deadline: 0 }])
})
