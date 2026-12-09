import '../../../unused-default-rpc-methods.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationDb } from '../../../../orchestration/db'
import {
  assertWorkstreamWorkerCapacity,
  countLiveWorkstreamDispatches
} from '../../../../orchestration/db/dispatch-depth'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks,
  type WorkstreamWorkerHooks
} from '../../../../orchestration/workstream-worker-hooks'
import type { OrchestrationSessionCaller } from '../../../../orchestration/orchestration-caller-identity'
import { formatQuirkySessionAddress } from '../../../../../../shared/quirky-session-address'
import { testQuirkySessionId } from '../../../../../../shared/quirky-session-address-test-fixture'
import { ORCHESTRATION_METHODS } from '../../orchestration'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerStart reads only the fields each stubbed runtime result supplies.
const partialRuntimeResult = (value: object): never => value as never

describe('workstream worker cap', () => {
  const coordinatorPaneKey = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const previousHooks = getWorkstreamWorkerHooks()
  let db: OrchestrationDb
  let runtime: QuirkyRuntimeService
  let runId: string

  function installWorkstreamHooks(workerCap: number): void {
    const hooks: WorkstreamWorkerHooks = {
      ...previousHooks,
      workstreamForRun: (id) => (id === runId ? { workstreamId: 'ws_1', workerCap } : null),
      allocateBranch: () => Promise.resolve('you/acme-412'),
      registerOwnedMember: () => Promise.resolve()
    }
    setWorkstreamWorkerHooks(hooks)
  }

  /** A live worker dispatch, made while no workstream hooks are installed so the cap cannot refuse the seed. */
  function seedDispatch(options: { federated?: boolean } = {}): string {
    return db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'seeded worker',
      taskRunId: runId,
      startOptions: {},
      ...(options.federated
        ? {
            federation: {
              environmentId: 'env_1',
              environmentName: 'remote',
              peerFingerprint: 'peer',
              protocolVersion: 1
            }
          }
        : {})
    }).dispatch.id
  }

  function setWorkerState(dispatchId: string, state: string): void {
    db.db
      .prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?')
      .run(state, dispatchId)
  }

  function prepareStart(orchestrationCaller?: OrchestrationSessionCaller) {
    const task = db.createTask({ spec: 'capped task', runId })
    const method = ORCHESTRATION_METHODS.find(
      (candidate) => candidate.name === 'orchestration.workerStart'
    )
    if (!method) {
      throw new Error('workerStart method is not registered')
    }
    const params = method.params!.parse({
      task: task.id,
      from: 'term_coord',
      worktree: 'new-top-level',
      name: 'capped-worker',
      agent: 'codex'
    })
    return {
      task,
      start: () =>
        method.handler(params, { runtime, ...(orchestrationCaller && { orchestrationCaller }) })
    }
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runtime = new QuirkyRuntimeService()
    runtime.setOrchestrationDb(db)
    runId = db.createRun({
      objective: 'workstream cap',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey
    }).id
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? coordinatorPaneKey
        : handle === 'term_worker'
          ? 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
          : null
    )
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle === 'term_worker' ? 'runtime_test:term_worker:1' : null
    )
    vi.spyOn(runtime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue(
      partialRuntimeResult({
        handle: 'term_coord',
        worktreeId: 'repo::parent',
        status: 'running'
      })
    )
    vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue(
      partialRuntimeResult({
        id: 'repo::parent',
        repoId: 'repo'
      })
    )
    vi.spyOn(runtime, 'showRepo').mockResolvedValue(
      partialRuntimeResult({ id: 'repo', kind: 'git' })
    )
    vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue(
      partialRuntimeResult({
        worktree: { id: 'repo::created', repoId: 'repo' },
        startupTerminal: { spawned: true, handle: 'term_worker' },
        setupReceipt: {
          requested: 'run',
          hookFound: false,
          startupPolicy: 'start-immediately',
          state: 'not_configured'
        }
      })
    )
    vi.spyOn(runtime, 'createTerminal')
    vi.spyOn(runtime, 'listTerminals').mockResolvedValue(
      partialRuntimeResult({
        terminals: [{ handle: 'term_worker', title: 'Codex' }],
        totalCount: 1,
        truncated: false
      })
    )
    vi.spyOn(runtime, 'waitForTerminal').mockResolvedValue({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    vi.spyOn(runtime, 'waitForSetupTerminalCompletion').mockReturnValue(
      new Promise(() => undefined)
    )
    vi.spyOn(runtime, 'getTerminalOrchestrationCliCommand').mockReturnValue('quirky')
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockResolvedValue({
      handle: 'term_worker',
      accepted: true,
      bytesWritten: 1
    })
  })

  afterEach(() => {
    setWorkstreamWorkerHooks(previousHooks)
    db.close()
    vi.restoreAllMocks()
  })

  it('refuses the start that would exceed the cap and applies no effects', async () => {
    for (let i = 0; i < 4; i += 1) {
      seedDispatch()
    }
    installWorkstreamHooks(4)

    const { task, start } = prepareStart()

    await expect(start()).rejects.toMatchObject({
      code: 'workstream_worker_cap',
      message: expect.stringMatching(/4 live workers.*4 are running/),
      data: expect.objectContaining({ effectsApplied: false })
    })
    expect(runtime.createManagedWorktree).not.toHaveBeenCalled()
    expect(runtime.createTerminal).not.toHaveBeenCalled()
    expect(runtime.sendTerminalAgentPrompt).not.toHaveBeenCalled()
    expect(db.getTask(task.id)?.status).toBe('ready')
    expect(db.getDispatchContext(task.id)).toBeUndefined()
    expect(countLiveWorkstreamDispatches(db, runId)).toBe(4)
  })

  it('refuses a start from a liaison Run before any worktree, terminal or row exists', async () => {
    setWorkstreamWorkerHooks({
      ...previousHooks,
      isLiaisonRun: (id) => id === runId
    })

    const { task, start } = prepareStart()

    await expect(start()).rejects.toMatchObject({
      reason: 'liaison_cannot_start_workers',
      data: expect.objectContaining({ effectsApplied: false })
    })
    expect(runtime.createManagedWorktree).not.toHaveBeenCalled()
    expect(runtime.createTerminal).not.toHaveBeenCalled()
    expect(runtime.sendTerminalAgentPrompt).not.toHaveBeenCalled()
    expect(db.getTask(task.id)?.status).toBe('ready')
    expect(db.getDispatchContext(task.id)).toBeUndefined()
    expect(countLiveWorkstreamDispatches(db, runId)).toBe(0)
  })

  it('refuses a start from a liaison session bound to an ordinary Run, whatever the Run id', async () => {
    const liaisonSession = testQuirkySessionId('4a7c1e92-3b5d-4f08-9e61-c2d8a0b73f15')
    const ordinaryRun = db.createRun({
      objective: 'rebound ordinary run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorQuirkySessionId: liaisonSession
    })
    setWorkstreamWorkerHooks({
      ...previousHooks,
      workstreamForOrchestratorSession: (id) =>
        id === liaisonSession ? { workstreamId: 'ws_1', role: 'liaison' } : null
    })

    const { task, start } = prepareStart({
      address: formatQuirkySessionAddress(liaisonSession),
      terminalHandle: null,
      paneKey: null,
      quirkySessionId: liaisonSession,
      sessionId: liaisonSession,
      workspaceId: 'fw-1'
    })

    await expect(start()).rejects.toMatchObject({
      reason: 'liaison_cannot_start_workers',
      data: expect.objectContaining({ effectsApplied: false })
    })
    expect(runtime.createManagedWorktree).not.toHaveBeenCalled()
    expect(runtime.createTerminal).not.toHaveBeenCalled()
    expect(db.getTask(task.id)?.status).toBe('ready')
    expect(countLiveWorkstreamDispatches(db, ordinaryRun.id)).toBe(0)
  })

  it('admits the start that takes the last slot', async () => {
    for (let i = 0; i < 3; i += 1) {
      seedDispatch()
    }
    installWorkstreamHooks(4)

    const { start } = prepareStart()

    await expect(start()).resolves.toMatchObject({ state: 'ready' })
    expect(countLiveWorkstreamDispatches(db, runId)).toBe(4)
  })

  it("keeps the last slot for the orchestrator's own starts, never a helper's", () => {
    for (let i = 0; i < 3; i += 1) {
      seedDispatch()
    }
    installWorkstreamHooks(4)

    expect(() => assertWorkstreamWorkerCapacity(db, runId, { helper: true })).toThrow(
      expect.objectContaining({ code: 'workstream_worker_cap' })
    )
    expect(() => assertWorkstreamWorkerCapacity(db, runId)).not.toThrow()
  })

  it('lets only one of two concurrent starts take the last slot', async () => {
    for (let i = 0; i < 3; i += 1) {
      seedDispatch()
    }
    installWorkstreamHooks(4)

    const first = prepareStart()
    const second = prepareStart()
    const settled = await Promise.allSettled([first.start(), second.start()])

    expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    const refused = settled.filter((outcome) => outcome.status === 'rejected')
    expect(refused).toHaveLength(1)
    expect(refused[0]).toMatchObject({ reason: { code: 'workstream_worker_cap' } })
    expect(countLiveWorkstreamDispatches(db, runId)).toBe(4)
  })

  it('refuses at the dispatch row itself, where concurrent starts are serialised', () => {
    for (let i = 0; i < 3; i += 1) {
      seedDispatch()
    }
    installWorkstreamHooks(4)

    expect(() => seedDispatch()).not.toThrow()
    const task = db.createTask({ spec: 'one too many', runId })
    expect(() =>
      db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: task.id,
        startOptions: {}
      })
    ).toThrowError(expect.objectContaining({ code: 'workstream_worker_cap' }))
    expect(db.getTask(task.id)?.status).toBe('ready')
    expect(countLiveWorkstreamDispatches(db, runId)).toBe(4)
  })

  it('does not count released, failed, abandoned or succeeded dispatches', () => {
    const settled = ['stopped', 'failed', 'abandoned', 'succeeded'].map((state) => {
      const dispatchId = seedDispatch()
      setWorkerState(dispatchId, state)
      return dispatchId
    })
    const live = seedDispatch()
    setWorkerState(live, 'start_unknown')

    expect(settled).toHaveLength(4)
    expect(countLiveWorkstreamDispatches(db, runId)).toBe(1)
  })

  it('counts a federated dispatch once and stops counting it when it is released', () => {
    const remote = seedDispatch({ federated: true })
    seedDispatch()

    expect(countLiveWorkstreamDispatches(db, runId)).toBe(2)

    setWorkerState(remote, 'stopped')

    expect(countLiveWorkstreamDispatches(db, runId)).toBe(1)
  })

  it('counts only the Run it is asked about', () => {
    seedDispatch()
    const otherRun = db.createRun({
      objective: 'other',
      coordinatorHandle: 'term_other',
      coordinatorPaneKey: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })

    expect(countLiveWorkstreamDispatches(db, otherRun.id)).toBe(0)
  })

  it('leaves a Run outside any workstream unaffected by the cap', async () => {
    for (let i = 0; i < 5; i += 1) {
      seedDispatch()
    }

    const { start } = prepareStart()

    await expect(start()).resolves.toMatchObject({ state: 'ready' })
  })
})
