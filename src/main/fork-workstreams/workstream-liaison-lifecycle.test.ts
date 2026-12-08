import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  Decision,
  LiaisonState,
  StandingRule
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  setLiaisonStateListener,
  setReplacementSessionStopper,
  stopReplacementSession,
  type LiaisonStateListener
} from './workstream-liaison-lifecycle'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

type LaunchArgs = Parameters<WorkstreamPorts['launchOrchestrator']>[0]
type RunArgs = Parameters<WorkstreamPorts['createRun']>[0]

const DECISION: Decision = {
  id: 'dec_1',
  number: 1,
  question: 'Ship behind a flag?',
  options: [{ id: 'yes', label: 'Yes' }],
  presented: null,
  refs: { todoIds: [], workerSessionIds: [] },
  floor: null,
  source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
  stage: null,
  state: 'waiting-on-you',
  askId: null,
  batchId: null,
  sentAt: null,
  settlement: null,
  history: [],
  retired: false,
  createdAt: '2026-12-03T10:00:00.000Z',
  updatedAt: '2026-12-03T10:00:00.000Z'
}

const RULE: StandingRule = {
  id: 'rule_1',
  text: 'Never touch the billing module',
  createdBy: 'user',
  fromDecisionId: null,
  createdAt: '2026-12-03T10:00:00.000Z',
  removedAt: null
}

describe('WorkstreamLiaisonLifecycle', () => {
  let root: string
  let minted: number
  let launches: LaunchArgs[]
  let runs: (RunArgs & { runId: string })[]
  let stopped: string[]
  let states: [string, LiaisonState][]
  let failLaunch: ((args: LaunchArgs) => boolean) | null
  let beforeLaunch: ((args: LaunchArgs) => void) | null

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-liaison-'))
    minted = 0
    launches = []
    runs = []
    stopped = []
    states = []
    failLaunch = null
    beforeLaunch = null
    const listener: LiaisonStateListener = (id, state) => states.push([id, state])
    setLiaisonStateListener(listener)
  })

  afterEach(() => {
    setLiaisonStateListener(null)
    setReplacementSessionStopper(null)
    rmSync(root, { recursive: true, force: true })
  })

  function storeDir(): string {
    return join(root, 'profile', 'workstreams')
  }

  function build(): WorkstreamService {
    const ports: WorkstreamPorts = {
      workspaceDir: () => join(root, 'quirky', 'workspaces'),
      branchPrefix: () => Promise.resolve(null),
      fetchTracker: () => Promise.resolve(null),
      ensureProjectGroup: () => Promise.resolve('group-1'),
      createFolderWorkspace: () => Promise.resolve({ id: `fw-${minted}` }),
      removeFolderWorkspace: () => Promise.resolve(),
      mintOrchestratorSessionId: (agent) => `${agent}_session_${(minted += 1)}`,
      createRun: (args) => {
        const runId = `run_${runs.length + 1}`
        runs.push({ ...args, runId })
        return runId
      },
      launchOrchestrator: (args) => {
        beforeLaunch?.(args)
        launches.push(args)
        return failLaunch?.(args) ? Promise.reject(new Error('no agent binary')) : Promise.resolve()
      },
      stopOrchestrator: (sessionId) => {
        stopped.push(sessionId)
        return Promise.resolve()
      },
      removeMember: () => Promise.resolve(),
      memberExists: () => Promise.resolve(true),
      repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
      sessionWorkspace: () => Promise.resolve(null),
      attachDestination: () => Promise.reject(new Error('not used')),
      readMemberEvidence: () =>
        Promise.resolve({
          exists: true,
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          review: 'merged'
        }),
      liveWorkerCount: () => 0
    }
    return new WorkstreamService({ store: new WorkstreamStore(storeDir()), ports })
  }

  async function rewrite(id: string, change: (draft: Workstream) => void): Promise<void> {
    const store = new WorkstreamStore(storeDir())
    const record = store.loadAll().find((entry) => entry.id === id)
    if (!record) {
      throw new Error('record missing')
    }
    change(record)
    await store.save(record)
  }

  const isLiaisonLaunch = (args: LaunchArgs): boolean => args.role === 'liaison'

  it('launches the liaison after the orchestrator, on its own Run that has no workstream', async () => {
    const service = build()

    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })

    expect(launches.map((args) => args.role)).toEqual([undefined, 'liaison'])
    expect(runs).toEqual([
      expect.objectContaining({ workstreamId: created.id, runId: created.runId }),
      expect.objectContaining({
        runId: created.liaison?.runId,
        coordinatorSessionId: created.liaison?.agentSessionId
      })
    ])
    expect(runs[1].workstreamId).toBeUndefined()
    expect(created.settings.liaisonEnabled).toBe(true)
    expect(created.liaison).toMatchObject({
      agent: 'claude',
      state: 'running',
      providerSessionId: null,
      restarts: []
    })
    expect(created.liaison?.agentSessionId).not.toBe(created.orchestrator.agentSessionId)
    expect(launches[0].prompt).toContain('never address the user directly')
    expect(launches[1].prompt).toContain("You are the user's liaison")
    expect(states).toEqual([[created.id, 'running']])
  })

  it('persists the liaison record before it launches', async () => {
    const service = build()
    let seen: Workstream | undefined
    beforeLaunch = (args) => {
      if (args.role === 'liaison') {
        seen = new WorkstreamStore(storeDir()).loadAll()[0]
      }
    }

    await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })

    expect(seen?.liaison).toMatchObject({ state: 'starting', runId: 'run_2' })
  })

  it('leaves the liaison stopped and tells the listener when its launch fails', async () => {
    failLaunch = isLiaisonLaunch
    const service = build()

    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })

    expect(created.orchestrator.state).toBe('running')
    expect(created.liaison?.state).toBe('stopped')
    expect(created.activity.at(-1)?.summary).toContain('no agent binary')
    expect(states).toEqual([[created.id, 'stopped']])
  })

  it('turns the liaison off by closing its session, and keeps the decisions and rules', async () => {
    const created = await build().create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await rewrite(created.id, (draft) => {
      draft.decisions = [DECISION]
      draft.rules = [RULE]
    })
    const service = build()
    states.length = 0

    const off = await service.setLiaisonEnabled(created.id, false)

    expect(stopped).toEqual([created.liaison?.agentSessionId])
    expect(off.settings.liaisonEnabled).toBe(false)
    expect(off.liaison?.state).toBe('stopped')
    expect(off.decisions).toEqual([DECISION])
    expect(off.rules).toEqual([RULE])
    expect(states).toEqual([[created.id, 'stopped']])
  })

  it('closes an unwanted replacement session through the port the service was built with', async () => {
    build()

    await stopReplacementSession('claude_replacement')

    expect(stopped).toEqual(['claude_replacement'])
  })

  it('creates the Run and launches when a workstream without a liaison turns it on', async () => {
    const created = await build().create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await rewrite(created.id, (draft) => {
      delete draft.liaison
      delete draft.settings.liaisonEnabled
    })
    const service = build()
    runs.length = 0
    launches.length = 0
    states.length = 0

    const on = await service.setLiaisonEnabled(created.id, true)

    expect(runs).toHaveLength(1)
    expect(runs[0].workstreamId).toBeUndefined()
    expect(launches).toHaveLength(1)
    expect(launches[0]).toMatchObject({ role: 'liaison', sessionId: on.liaison?.agentSessionId })
    expect(launches[0].prompt).toContain("You are the user's liaison")
    expect(on.settings.liaisonEnabled).toBe(true)
    expect(on.liaison).toMatchObject({ state: 'running', runId: runs[0].runId })
    expect(on.activity.map((entry) => entry.kind)).toContain('liaison-toggled')
    expect(states).toEqual([[created.id, 'running']])
  })

  it('starts a fresh liaison on a new Run when one that was turned off is turned back on', async () => {
    const service = build()
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.setLiaisonEnabled(created.id, false)
    launches.length = 0

    const on = await service.setLiaisonEnabled(created.id, true)

    expect(on.liaison?.state).toBe('running')
    expect(on.liaison?.runId).not.toBe(created.liaison?.runId)
    expect(on.liaison?.agentSessionId).not.toBe(created.liaison?.agentSessionId)
    expect(launches[0].prompt).toContain('replacing an earlier one')
  })

  it('stops the liaison when the workstream closes and relaunches it on reopen when enabled', async () => {
    const service = build()
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    states.length = 0

    const closed = await service.closeCommit(created.id, { removeWorkspaceKeys: [] })

    expect(stopped).toContain(created.liaison?.agentSessionId)
    expect(closed.liaison?.state).toBe('stopped')
    expect(states).toEqual([[created.id, 'stopped']])

    launches.length = 0
    const reopened = await service.reopen(created.id)

    expect(reopened.liaison?.state).toBe('running')
    expect(launches.map((args) => args.role)).toEqual([undefined, 'liaison'])
    expect(launches[1].prompt).toContain('replacing an earlier one')
  })

  it('does not relaunch a liaison that was turned off before the close', async () => {
    const service = build()
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.setLiaisonEnabled(created.id, false)
    await service.closeCommit(created.id, { removeWorkspaceKeys: [] })
    launches.length = 0

    const reopened = await service.reopen(created.id)

    expect(launches.map((args) => args.role)).toEqual([undefined])
    expect(reopened.liaison?.state).toBe('stopped')
  })

  describe('recovering a missing seat', () => {
    async function seatless(): Promise<{ service: WorkstreamService; id: string }> {
      const created = await build().create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
      await rewrite(created.id, (draft) => {
        delete draft.liaison
      })
      launches.length = 0
      runs.length = 0
      states.length = 0
      return { service: build(), id: created.id }
    }

    it('launches a seat for an enabled workstream without touching the setting', async () => {
      const { service, id } = await seatless()

      const launched = await service.recoverMissingLiaisonSeat(id)

      expect(launched).toBe(true)
      expect(launches.map((args) => args.role)).toEqual(['liaison'])
      const after = service.get(id).workstream
      expect(after.settings.liaisonEnabled).toBe(true)
      expect(after.liaison?.state).toBe('running')
      expect(after.activity.map((entry) => entry.kind)).not.toContain('liaison-toggled')
    })

    it('launches nothing when a disable is queued ahead of the repair, and leaves it disabled', async () => {
      const { service, id } = await seatless()

      const disabling = service.setLiaisonEnabled(id, false)
      const launched = await service.recoverMissingLiaisonSeat(id)
      await disabling

      expect(launched).toBe(false)
      expect(launches).toEqual([])
      expect(runs).toEqual([])
      expect(service.get(id).workstream.settings.liaisonEnabled).toBe(false)
    })

    it('launches nothing when the workstream already has a seat or is archived', async () => {
      const service = build()
      const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
      launches.length = 0

      expect(await service.recoverMissingLiaisonSeat(created.id)).toBe(false)

      await service.setLiaisonEnabled(created.id, false)
      await service.closeCommit(created.id, { removeWorkspaceKeys: [] })
      await rewrite(created.id, (draft) => {
        delete draft.liaison
        draft.settings.liaisonEnabled = true
      })

      expect(await build().recoverMissingLiaisonSeat(created.id)).toBe(false)
      expect(launches).toEqual([])
    })
  })

  it('tells the listener when a supervisor settles the liaison as running or stopped, and not while it restarts', async () => {
    const service = build()
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    states.length = 0

    await service.updateLiaison(created.id, { state: 'restarting' })
    await service.updateLiaison(created.id, { state: 'running' })
    await service.updateLiaison(created.id, { state: 'stopped' })

    expect(states).toEqual([
      [created.id, 'running'],
      [created.id, 'stopped']
    ])
  })

  it('applies a liaison patch only while the expected Run and session hold, and announces nothing otherwise', async () => {
    const service = build()
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    const runId = created.liaison?.runId ?? ''
    states.length = 0

    const stale = await service.updateLiaison(created.id, {
      state: 'stopped',
      expect: { runId, agentSessionId: 'liaison_other' }
    })
    const otherRun = await service.updateLiaison(created.id, {
      state: 'stopped',
      expect: { runId: 'run_other', agentSessionId: created.liaison?.agentSessionId ?? null }
    })

    expect([stale.liaison?.state, otherRun.liaison?.state]).toEqual(['running', 'running'])
    expect(states).toEqual([])

    const held = await service.updateLiaison(created.id, {
      state: 'stopped',
      expect: { runId, agentSessionId: created.liaison?.agentSessionId ?? null }
    })

    expect(held.liaison?.state).toBe('stopped')
    expect(states).toEqual([[created.id, 'stopped']])
  })
})
