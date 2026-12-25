import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { ValidDiscoveredPlugin } from '../../../src/main/plugins/plugin-discovery'
import { recoveryItemsFromChildren } from '../../../src/packages/plugin-sdk/recovery-state'
import { sessionsOwner } from '../../../src/main/plugins/plugin-sessions-owner'
import { PluginWorkflows } from '../../../src/main/plugins/plugin-workflows'
import { pluginManifestSchema } from '../../../src/shared/plugins/plugin-manifest'
import {
  sessionChildRecordResult,
  sessionChildrenReadResult,
  type SessionChildEvent
} from '../../../src/shared/plugins/session-children'
import { CountedAgentRuntime } from './counted-agent-runtime'
import { ExitBoundaries } from './exit-boundaries'
import { recordObservation } from './recovery-observation'

const bundle = vi.hoisted(() => ({ entry: '' }))
// Tests run from source, so the store's thread needs its built entry. Only its path changes.
vi.mock('../../../src/main/worker-thread-entry-path', () => ({
  currentWorkerEntryLayout: () => ({}),
  resolveWorkerThreadEntryPath: () => bundle.entry
}))

const PROJECT = 'folder:notes'
const RUN = { projectKey: PROJECT, rootId: 'run-1' }
const CHILD = { childId: 'writer', attempt: 1 }
const directories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-recovery-children-'))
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
afterAll(() => Promise.all(directories.map((path) => rm(path, { recursive: true, force: true }))))

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'flows',
  publisher: 'lab',
  name: 'Flows',
  version: '1.0.0',
  engines: { quirky: '>=2.0.0' },
  pluginApi: 2,
  main: 'worker.mjs',
  requires: { commands: 1, invocation: 1, projects: 1, sessions: 1, 'sessions.children': 1 },
  capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }],
  contributes: { commands: [{ id: 'run', title: 'Run' }] }
})
const plugin: ValidDiscoveredPlugin = {
  pluginKey: 'lab.flows',
  manifest,
  projectId: PROJECT,
  projectScopes: [PROJECT],
  rootDir: '/tmp/lab',
  isDev: false,
  contentHash: null,
  consentFingerprint: 'lab.flows',
  generation: 'gen-1'
}
const folder = { id: 'notes', name: 'Notes', projectGroupId: null }

/** One run with one paid child, on the real store thread, session owner and launch file. */
class RunHost {
  readonly boundaries = new ExitBoundaries(() => this.exit())
  readonly agents = new CountedAgentRuntime('child', this.boundaries)
  private live: PluginWorkflows | null = null

  constructor(private readonly directory: string) {
    const stop = this.agents.stopChat
    this.agents.stopChat = async (sessionId) => {
      await this.boundaries.cross('stop requested')
      await stop(sessionId)
      await this.boundaries.cross('stop performed')
    }
  }

  start(): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session owner reads only these members of the store.
    const store = {
      getSettings: () => ({ disabledTuiAgents: [] }),
      getFolderWorkspaces: () => [folder],
      getAllWorktreeMeta: () => ({})
    } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the counted runtime and the evidence below replace every use.
    const runtime = {} as never
    const { agents } = this
    this.live = new PluginWorkflows(
      this.directory,
      undefined,
      async () => null,
      () => true,
      async () => {},
      async () => ({ projects: [], groups: [], folders: [folder], worktrees: [], repos: [] }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        sessions: sessionsOwner(store, runtime, this.directory, agents, {
          chatObserved: () => true,
          chatExited: (sessionId) => agents.sessions.get(sessionId)?.open === false,
          chatDelegated: () => [],
          terminalExited: () => false,
          terminalDelegated: () => []
        })
      }
    )
    this.live.reconcile([plugin])
  }

  exit(): void {
    this.live?.close()
    this.live = null
  }

  private async call(
    boundary: string,
    method: string,
    input: Record<string, unknown>
  ): Promise<unknown> {
    await this.boundaries.cross(`${boundary} requested`)
    if (!this.live) {
      throw new Error('The host is not running')
    }
    const value = await this.live.bind(plugin)(method, input)
    await this.boundaries.cross(`${boundary} answered`)
    return value
  }

  async record(event: SessionChildEvent) {
    return sessionChildRecordResult.parse(
      await this.call(event.type, 'sessions.recordChild', { ...RUN, event })
    )
  }

  async read() {
    return sessionChildrenReadResult.parse(await this.call('read', 'sessions.readChildren', RUN))
      .children
  }

  /** The whole run from its start. A retry says the same things again. */
  async launchChild(): Promise<void> {
    await this.record({
      type: 'open',
      generation: 1,
      policy: 'all-settled',
      allowance: {
        id: 'loop',
        parentId: null,
        state: 'open',
        limits: { costMicros: 100, concurrency: 1 }
      }
    })
    const opId = 'writer:1'
    await this.record({
      type: 'attach',
      generation: 1,
      child: {
        id: CHILD.childId,
        parentId: RUN.rootId,
        workspaceId: 'folder:notes',
        writes: true,
        leaseId: null,
        relation: { blocksCompletion: true, cancelWithParent: true, sharesBudget: true }
      },
      attempt: 1,
      opId,
      reservation: {
        opId,
        digest: 'sha:writer',
        allowanceId: 'loop',
        kind: 'worker',
        pool: 'work',
        round: null,
        slots: 1,
        uses: {},
        metered: true,
        bound: { costMicros: 60, activeMs: null },
        boundKind: { costMicros: 'estimate', activeMs: 'none' }
      }
    })
    await this.record({ type: 'dispatch', generation: 1, ...CHILD })
    await this.call('launch', 'sessions.launch', {
      projectKey: PROJECT,
      operationId: opId,
      workspaceId: 'folder:notes',
      agent: 'claude'
    })
  }
}

const LAUNCH_EXITS = [
  'attach requested',
  'attach answered',
  'dispatch answered',
  'agent.launchReplay requested',
  'agent.launchReplay performed',
  'launch answered'
]

it.each(LAUNCH_EXITS)(
  'holds one session and one reservation after a host exit at %s',
  async (at) => {
    const host = new RunHost(await temporaryDirectory())
    host.start()
    const exited = host.boundaries.arm(at, 'host')
    void host.launchChild()
    await exited

    host.start()
    if (at === 'agent.launchReplay performed') {
      await expect(host.launchChild()).rejects.toThrow('outcome unknown')
      expect((await host.read())?.completion.blockers).toEqual([
        { ...CHILD, reason: 'unverifiable' }
      ])
      expect(recoveryItemsFromChildren(await host.read())).toMatchObject({
        items: [
          {
            cause: 'child_unverifiable',
            subject: { kind: 'child-task', id: CHILD.childId },
            scope: { workspaceIds: ['folder:notes'], held: true },
            blocked: { retry: 'needs-proof' }
          }
        ],
        requiredChildren: { state: 'tracked', open: 1, total: 1 },
        orphanedChildren: { state: 'counted', value: 1 }
      })
      host.agents.deliverLaunchEvidence()
    }
    await host.launchChild()

    expect(host.agents.sessions.size).toBe(1)
    expect(await host.read()).toMatchObject({
      children: [{ id: CHILD.childId, attempts: 1, state: 'idle', sessionId: 'child-session-1' }],
      budget: { heldMicros: 60, concurrency: { used: 1, limit: 1 } }
    })
    expect(recoveryItemsFromChildren(await host.read())).toMatchObject({
      items: [{ cause: 'child_idle', evidence: [{ id: 'child-session-1', state: 'available' }] }],
      orphanedChildren: { state: 'counted', value: 0 }
    })
    host.exit()
    recordObservation({
      request: 'child task',
      owner: 'plugin project store',
      exit: at,
      lost: 'host',
      outcome: 'one session, one reservation',
      counters: {
        launchRequests: host.agents.launchRequests,
        sessionsStarted: host.agents.sessions.size
      }
    })
  }
)

it.each(['cancel requested', 'stop requested', 'stop performed', 'cancel answered'])(
  'charges and stops the child once after a host exit at %s',
  async (at) => {
    const host = new RunHost(await temporaryDirectory())
    host.start()
    await host.launchChild()
    const reading = { type: 'usage', ...CHILD, quality: 'reported' } as const
    await host.record({ ...reading, cumulativeMicros: 45, final: true })
    const cancel = { type: 'cancel', generation: 1 } as const
    const exited = host.boundaries.arm(at, 'host')
    void host.record(cancel)
    await exited

    host.start()
    await host.record({ ...reading, cumulativeMicros: 30, final: false })
    await host.record({ ...reading, cumulativeMicros: 45, final: true })
    const { children } = await host.record(cancel)
    expect(children).toMatchObject({
      completion: { status: 'complete', result: 'cancelled' },
      heldWorkspaces: [],
      pendingStops: [],
      budget: { spentMicros: 45, heldMicros: 0, concurrency: { used: 0, limit: 1 } }
    })
    expect(host.boundaries.trace.filter((step) => step === 'stop performed')).toHaveLength(1)
    host.exit()
    recordObservation({
      request: 'child cancel',
      owner: 'plugin project store',
      exit: at,
      lost: 'host',
      outcome: 'stopped with proof, charged once',
      counters: { sessionsStarted: host.agents.sessions.size }
    })
  }
)
