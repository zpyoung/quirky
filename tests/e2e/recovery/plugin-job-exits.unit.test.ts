import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { jobClaim } from '../../../src/main/plugins/plugin-workflow-store'
import { PluginWorkflows } from '../../../src/main/plugins/plugin-workflows'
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
