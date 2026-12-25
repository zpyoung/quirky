import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationDb } from '../../../../orchestration/db'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { eraseRpcMethods } from '../../../core'

// The aggregate terminal inventory only iterates registered providers, so a
// dropped relay clears `connected` for every remote PTY at once. That is lost
// contact, not a death certificate.
describe('worker-stop against a terminal we lost contact with', () => {
  let db: OrchestrationDb
  let runtime: QuirkyRuntimeService

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runtime = new QuirkyRuntimeService()
    runtime.setOrchestrationDb(db)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(
      'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    )
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockReturnValue('runtime:pty:1')
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue({
      handle: 'term_worker',
      worktreeId: 'repo::worktree',
      connected: false,
      status: 'exited'
    } as never)
  })

  afterEach(() => db.close())

  async function call(name: string, params: Record<string, unknown>) {
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === name
    )
    if (!method) {
      throw new Error(`Method not found: ${name}`)
    }
    return method.handler(method.params!.parse(params), { runtime })
  }

  function createWorker() {
    const run = db.createRun({
      objective: 'Verdict',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    })
    const task = db.createTask({ spec: 'stop worker', runId: run.id })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      runtimeEpoch: runtime.getRuntimeId()
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      processIncarnation: 'runtime:pty:1',
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: [{ kind: 'terminal', action: 'created', id: 'term_worker' }],
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    return started.dispatch
  }

  it('reports the process as unverifiable, not exited, when the link dropped', async () => {
    vi.spyOn(runtime, 'getTerminalLivenessVerdict').mockReturnValue({
      status: 'unverifiable',
      reason: 'its SSH provider is no longer registered'
    })
    const closeTerminal = vi.spyOn(runtime, 'closeTerminal').mockResolvedValue({
      handle: 'term_worker',
      tabId: 'tab_worker',
      ptyKilled: false,
      ptyStopVerdict: 'unverifiable',
      ptyStopReason: 'its SSH provider is no longer registered'
    })
    const dispatch = createWorker()

    await expect(
      call('orchestration.workerShow', { dispatch: dispatch.id })
    ).resolves.toMatchObject({
      observation: {
        status: 'unverifiable',
        exactWorker: true,
        reason: 'its SSH provider is no longer registered'
      }
    })

    const stopped = (await call('orchestration.workerStop', { dispatch: dispatch.id })) as {
      state: string
      processAction: string
      lastError: string
    }
    // Losing contact is a reason to report honestly, never to stop trying.
    expect(closeTerminal).toHaveBeenCalledWith('term_worker')
    expect(stopped.processAction).toBe('closed_agent_terminal')
    expect(stopped.state).toBe('stop_unknown')
    expect(stopped.lastError).toContain('could not be confirmed stopped')
    expect(stopped.lastError).not.toContain('exited')
  })

  it('closes the terminal again when a stop with an unknown outcome is retried', async () => {
    vi.spyOn(runtime, 'getTerminalLivenessVerdict').mockReturnValue({
      status: 'unverifiable',
      reason: 'its SSH provider is no longer registered'
    })
    const unconfirmed = { handle: 'term_worker', tabId: 'tab_worker', ptyKilled: false }
    const closeTerminal = vi
      .spyOn(runtime, 'closeTerminal')
      .mockResolvedValueOnce(unconfirmed)
      .mockResolvedValueOnce({ ...unconfirmed, ptyKilled: true })
    const dispatch = createWorker()

    await expect(
      call('orchestration.workerStop', { dispatch: dispatch.id })
    ).resolves.toMatchObject({ state: 'stop_unknown' })
    await expect(
      call('orchestration.workerStop', { dispatch: dispatch.id })
    ).resolves.toMatchObject({ state: 'stopped', processAction: 'closed_agent_terminal' })

    expect(closeTerminal).toHaveBeenCalledTimes(2)
    expect(db.getWorkerDispatch(dispatch.id)).toMatchObject({ state: 'stopped', last_error: null })
  })

  it('does not settle a bare false close as stopped', async () => {
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue({
      handle: 'term_worker',
      worktreeId: 'repo::worktree',
      connected: true,
      status: 'running'
    } as never)
    vi.spyOn(runtime, 'closeTerminal').mockResolvedValue({
      handle: 'term_worker',
      tabId: 'tab_worker',
      ptyKilled: false
    })
    const dispatch = createWorker()

    const stopped = (await call('orchestration.workerStop', { dispatch: dispatch.id })) as {
      state: string
      lastError: string
    }

    expect(stopped.state).toBe('stop_unknown')
    expect(stopped.lastError).toContain('could not be confirmed stopped')
  })

  it('uses the canonical live verdict for an observed process', async () => {
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue({
      handle: 'term_worker',
      worktreeId: 'repo::worktree',
      connected: true,
      status: 'running'
    } as never)
    vi.spyOn(runtime, 'getTerminalLivenessVerdict').mockReturnValue({
      status: 'live',
      ptyIds: ['runtime:pty:1']
    })
    const dispatch = createWorker()

    await expect(
      call('orchestration.workerShow', { dispatch: dispatch.id })
    ).resolves.toMatchObject({
      observation: { status: 'live', exactWorker: true }
    })
  })

  it('does not close a legacy worker terminal without an ownership record', async () => {
    vi.spyOn(runtime, 'showTerminal').mockResolvedValue({
      handle: 'term_worker',
      worktreeId: 'repo::worktree',
      connected: true,
      status: 'running'
    } as never)
    vi.spyOn(runtime, 'getTerminalLivenessVerdict').mockReturnValue({
      status: 'live',
      ptyIds: ['runtime:pty:1']
    })
    const closeTerminal = vi.spyOn(runtime, 'closeTerminal')
    const dispatch = createWorker()
    const resource = db.getWorkerTerminalResourceByOwner(dispatch.id)
    if (!resource) {
      throw new Error('Expected worker terminal resource')
    }
    ;(db as unknown as { db: { prepare: (sql: string) => { run: (id: string) => void } } }).db
      .prepare('DELETE FROM worker_terminal_resources WHERE id = ?')
      .run(resource.id)

    await expect(
      call('orchestration.workerStop', { dispatch: dispatch.id })
    ).resolves.toMatchObject({
      state: 'stop_unknown',
      processAction: 'none',
      lastError: 'The worker terminal is unproven; no terminal was closed.'
    })
    expect(closeTerminal).not.toHaveBeenCalled()
  })

  it('does not let abandon overwrite a stop in progress', () => {
    const dispatch = createWorker()
    expect(db.beginWorkerStop(dispatch.id, runtime.getRuntimeId()).disposition).toBe('stopping')

    expect(() => db.abandonWorkerDispatch(dispatch.id, runtime.getRuntimeId())).toThrow(
      'is stopping; wait for worker-stop to settle before abandoning'
    )
    expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('stopping')
  })

  it('settles a locally proven exit without closing a terminal', async () => {
    const dispatch = createWorker()
    const closeTerminal = vi.spyOn(runtime, 'closeTerminal')

    await expect(
      call('orchestration.workerShow', { dispatch: dispatch.id })
    ).resolves.toMatchObject({
      observation: { status: 'exited', exactWorker: true }
    })

    await expect(
      call('orchestration.workerStop', { dispatch: dispatch.id })
    ).resolves.toMatchObject({ state: 'stopped', processAction: 'none' })
    expect(closeTerminal).not.toHaveBeenCalled()
  })
})
