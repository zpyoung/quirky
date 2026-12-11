import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type { OrchestrationDb } from '../../../../orchestration/db'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../../../../orchestration/workstream-worker-hooks'
import type { OrchestrationSessionCaller } from '../../../../orchestration/orchestration-caller-identity'
import { formatQuirkySessionAddress } from '../../../../../../shared/quirky-session-address'
import { testQuirkySessionId } from '../../../../../../shared/quirky-session-address-test-fixture'

describe('orchestration RPC methods', () => {
  const h = createOrchestrationRpcHarness()
  const { coordinatorPaneKey } = h
  let db: OrchestrationDb
  let runtime: QuirkyRuntimeService
  let ctx: RpcContext

  function setup(withBoundRun = true): void {
    ;({ db, runtime, ctx } = h.setup(withBoundRun))
  }

  afterEach(() => {
    h.cleanup()
  })

  async function call(name: string, params: Record<string, unknown>) {
    return h.call(name, params, ctx)
  }

  describe('lightweight Runs', () => {
    it('creates and binds a Run to the runtime-resolved caller pane', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(
        'tab_coord:11111111-1111-4111-8111-111111111111'
      )

      const created = (await call('orchestration.runCreate', {
        objective: 'Coordinate reviews',
        from: 'term_coord'
      })) as { run: { id: string; consumer_generation: number } }
      const current = (await call('orchestration.runCurrent', { from: 'term_coord' })) as {
        run: { id: string } | null
      }

      expect(created.run.consumer_generation).toBe(1)
      expect(current.run?.id).toBe(created.run.id)
    })

    it('publishes a run receipt without internal routing columns', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(
        'tab_coord:11111111-1111-4111-8111-111111111111'
      )

      const created = (await call('orchestration.runCreate', {
        objective: 'Coordinate reviews',
        from: 'term_coord'
      })) as { run: Record<string, unknown> }

      expect(created.run).not.toHaveProperty('coordinator_pane_key')
      expect(created.run).not.toHaveProperty('home_database')
      expect(created.run.consumer_generation).toBe(1)
    })

    it('requires runtime-observed stable pane identity for binding', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(null)

      await expect(
        call('orchestration.runCreate', { objective: 'No pane', from: 'term_stale' })
      ).rejects.toMatchObject({ code: 'stable_pane_required' })
      expect(db.listRuns().runs.filter((run) => run.legacy === 0)).toHaveLength(0)
    })

    it('rebinds explicitly, lists Runs, and keeps the legacy Run inspect-only', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
        handle === 'term_old'
          ? 'tab_old:11111111-1111-4111-8111-111111111111'
          : 'tab_new:22222222-2222-4222-9222-222222222222'
      )
      const created = (await call('orchestration.runCreate', {
        objective: 'Move me',
        from: 'term_old'
      })) as { run: { id: string } }
      const rebound = (await call('orchestration.runUse', {
        id: created.run.id,
        from: 'term_new'
      })) as { run: { consumer_generation: number } }
      const listed = (await call('orchestration.runList', {})) as {
        runs: { id: string; legacy: number }[]
      }

      expect(rebound.run.consumer_generation).toBe(2)
      expect(listed.runs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: created.run.id, legacy: 0 }),
          expect.objectContaining({ id: 'run_legacy_local', legacy: 1 })
        ])
      )
      await expect(
        call('orchestration.runUse', { id: 'run_legacy_local', from: 'term_new' })
      ).rejects.toMatchObject({ code: 'run_not_found' })
    })

    it('requires an explicit binding before task mutation', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(coordinatorPaneKey)

      await expect(
        call('orchestration.taskCreate', {
          spec: 'must not become global',
          callerTerminalHandle: 'term_coord'
        })
      ).rejects.toMatchObject({
        code: 'run_required',
        data: {
          effectsApplied: false,
          nextCommandArgs: ['skills', 'get', 'orchestration', '--full']
        }
      })
      expect(db.listTasks()).toHaveLength(0)
    })

    it('scopes task listing and fences the old coordinator after run-use', async () => {
      setup(false)
      const oldPane = 'tab_old:11111111-1111-4111-8111-111111111111'
      const newPane = 'tab_new:22222222-2222-4222-9222-222222222222'
      vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
        handle === 'term_old' ? oldPane : newPane
      )
      const runA = db.createRun({
        objective: 'A',
        coordinatorHandle: 'term_old',
        coordinatorPaneKey: oldPane
      })
      const runB = db.createRun({
        objective: 'B',
        coordinatorHandle: 'term_other',
        coordinatorPaneKey: newPane
      })
      const taskA = db.createTask({ spec: 'A work', runId: runA.id })
      db.createTask({ spec: 'B work', runId: runB.id })

      const listed = (await call('orchestration.taskList', { run: runA.id })) as {
        tasks: { id: string }[]
      }
      expect(listed.tasks.map((task) => task.id)).toEqual([taskA.id])

      db.bindRun({
        runId: runA.id,
        coordinatorHandle: 'term_new',
        coordinatorPaneKey: newPane
      })
      await expect(
        call('orchestration.taskCreate', {
          spec: 'stale write',
          run: runA.id,
          callerTerminalHandle: 'term_old'
        })
      ).rejects.toMatchObject({ code: 'consumer_fenced' })
    })

    it('cancels and fences the old Run waiter when run-use rebinds', async () => {
      setup(false)
      const oldPane = 'tab_old:11111111-1111-4111-8111-111111111111'
      const newPane = 'tab_new:22222222-2222-4222-9222-222222222222'
      vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
        handle === 'term_old' ? oldPane : newPane
      )
      const created = (await call('orchestration.runCreate', {
        objective: 'Wait fencing',
        from: 'term_old'
      })) as { run: { id: string } }
      const oldWait = call('orchestration.check', {
        terminal: 'term_old',
        wait: true,
        timeoutMs: 5_000
      })
      const fenced = expect(oldWait).rejects.toMatchObject({ code: 'consumer_fenced' })
      await Promise.resolve()

      await call('orchestration.runUse', {
        id: created.run.id,
        from: 'term_new'
      })

      await fenced
    })

    it('fences an unbound direct waiter when its pane creates a Run', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(coordinatorPaneKey)
      const directWait = call('orchestration.check', {
        terminal: 'term_coord',
        wait: true,
        timeoutMs: 5_000
      })
      const fenced = expect(directWait).rejects.toMatchObject({ code: 'consumer_fenced' })
      await Promise.resolve()

      await call('orchestration.runCreate', {
        objective: 'Claim the direct mailbox',
        from: 'term_coord'
      })

      await fenced
    })
  })

  describe('workstream-owned Runs', () => {
    const originalHooks = getWorkstreamWorkerHooks()
    const orchestratorSession = testQuirkySessionId('0b6f2d14-8c3a-4e57-9d10-5a1e7c4b9f22')
    const liaisonSession = testQuirkySessionId('4a7c1e92-3b5d-4f08-9e61-c2d8a0b73f15')
    const oldPane = 'tab_old:11111111-1111-4111-8111-111111111111'

    function sessionCaller(sessionId: typeof liaisonSession): OrchestrationSessionCaller {
      return {
        address: formatQuirkySessionAddress(sessionId),
        terminalHandle: null,
        paneKey: null,
        quirkySessionId: sessionId,
        sessionId,
        workspaceId: 'fw-1'
      }
    }

    function installHooks(workstreamRunId: string, liaisonRunId?: string): void {
      setWorkstreamWorkerHooks({
        ...originalHooks,
        workstreamForRun: (id) =>
          id === workstreamRunId ? { workstreamId: 'ws_1', workerCap: 4 } : null,
        workstreamForOrchestratorSession: (id) =>
          id === liaisonSession
            ? { workstreamId: 'ws_1', role: 'liaison' }
            : id === orchestratorSession
              ? { workstreamId: 'ws_1', role: 'orchestrator' }
              : null,
        isLiaisonRun: (id) => id === liaisonRunId
      })
    }

    afterEach(() => {
      setWorkstreamWorkerHooks(originalHooks)
    })

    it('refuses a liaison session binding the orchestrator Run and leaves its coordinator alone', async () => {
      setup(false)
      const workstreamRun = db.createRun({
        objective: 'workstream',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorQuirkySessionId: orchestratorSession
      })
      installHooks(workstreamRun.id)

      await expect(
        h.call(
          'orchestration.runUse',
          { id: workstreamRun.id, from: 'term_liaison' },
          { ...ctx, orchestrationCaller: sessionCaller(liaisonSession) }
        )
      ).rejects.toMatchObject({
        reason: 'caller_not_allowed',
        data: expect.objectContaining({ effectsApplied: false })
      })
      expect(db.getRun(workstreamRun.id)?.coordinator_quirky_session_id).toBe(orchestratorSession)
    })

    it('refuses a liaison session moving onto another Run or creating one', async () => {
      setup(false)
      const ordinary = db.createRun({
        objective: 'ordinary',
        coordinatorHandle: 'term_old',
        coordinatorPaneKey: oldPane
      })
      installHooks('run_none')
      const liaisonCtx = { ...ctx, orchestrationCaller: sessionCaller(liaisonSession) }

      await expect(
        h.call('orchestration.runUse', { id: ordinary.id, from: 'term_liaison' }, liaisonCtx)
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      await expect(
        h.call('orchestration.runCreate', { objective: 'drift', from: 'term_liaison' }, liaisonCtx)
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      expect(db.listRuns().runs.filter((run) => run.legacy === 0)).toHaveLength(1)
    })

    it('refuses any other caller binding a workstream or liaison Run it does not coordinate', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
        handle === 'term_old' ? oldPane : 'tab_new:22222222-2222-4222-9222-222222222222'
      )
      const workstreamRun = db.createRun({
        objective: 'workstream',
        coordinatorHandle: 'term_old',
        coordinatorPaneKey: oldPane
      })
      const liaisonRun = db.createRun({
        objective: 'liaison',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorQuirkySessionId: liaisonSession
      })
      installHooks(workstreamRun.id, liaisonRun.id)

      await expect(
        call('orchestration.runUse', { id: workstreamRun.id, from: 'term_new' })
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      await expect(
        call('orchestration.runUse', { id: liaisonRun.id, from: 'term_new' })
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      expect(db.getRun(workstreamRun.id)?.coordinator_pane_key).toBe(oldPane)
    })

    it('lets the recorded coordinator re-bind its own workstream Run', async () => {
      setup(false)
      vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(oldPane)
      const workstreamRun = db.createRun({
        objective: 'workstream',
        coordinatorHandle: 'term_old',
        coordinatorPaneKey: oldPane
      })
      installHooks(workstreamRun.id)

      await expect(
        call('orchestration.runUse', { id: workstreamRun.id, from: 'term_old' })
      ).resolves.toMatchObject({ run: { id: workstreamRun.id } })
    })
  })

  describe('orchestration.reset', () => {
    function seedResetState(): void {
      db.insertMessage({ from: 'a', to: 'b', subject: 'test' })
      db.createTask({ spec: 'work' })
    }

    it('resets all state', async () => {
      setup()
      seedResetState()
      const stopRelay = vi.spyOn(runtime, 'stopOrchestrationFederationRelay')

      const result = (await call('orchestration.reset', { all: true })) as { reset: string }
      expect(result.reset).toBe('all')
      expect(stopRelay).toHaveBeenCalledOnce()
      expect(db.getInbox()).toHaveLength(0)
      expect(db.listTasks()).toHaveLength(0)
    })

    it('resets tasks only', async () => {
      setup()
      seedResetState()
      const stopRelay = vi.spyOn(runtime, 'stopOrchestrationFederationRelay')

      await call('orchestration.reset', { tasks: true })
      expect(stopRelay).toHaveBeenCalledOnce()
      expect(db.getInbox()).toHaveLength(1)
      expect(db.listTasks()).toHaveLength(0)
    })

    it('reports work removed by a task reset in its original Run once', async () => {
      setup()
      const own = db.createTask({ spec: 'roots' })
      const dispatch = createRootDispatch(db, own.id, 'term_worker')
      const otherRun = db.createRun({
        objective: 'other',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const other = db.createTask({ runId: otherRun.id, spec: 'separate work' })

      await call('orchestration.reset', { tasks: true })
      await call('orchestration.reset', { tasks: true })

      await expect(
        call('orchestration.runShow', { id: own.run_id, removed: true })
      ).resolves.toMatchObject({
        removed: {
          tasks: 1,
          dispatches: 1,
          recent: expect.arrayContaining([
            { id: own.id, kind: 'task', removedAt: expect.any(String) },
            { id: dispatch.id, kind: 'dispatch', removedAt: expect.any(String) }
          ])
        }
      })
      await expect(
        call('orchestration.runShow', { id: otherRun.id, removed: true })
      ).resolves.toMatchObject({
        removed: {
          tasks: 1,
          dispatches: 0,
          recent: [{ id: other.id, kind: 'task', removedAt: expect.any(String) }]
        }
      })
    })

    it('resets messages only', async () => {
      setup()
      seedResetState()
      const stopRelay = vi.spyOn(runtime, 'stopOrchestrationFederationRelay')

      await call('orchestration.reset', { messages: true })
      expect(stopRelay).not.toHaveBeenCalled()
      expect(db.getInbox()).toHaveLength(0)
      expect(db.listTasks()).toHaveLength(1)
    })

    it.each([
      ['empty params', {}],
      ['false-only params', { all: false }],
      ['multi-scope task and messages params', { tasks: true, messages: true }],
      ['multi-scope all and tasks params', { all: true, tasks: true }],
      ['non-boolean params', { all: 'true' }]
    ])('rejects %s without mutating state', async (_name, params) => {
      setup()
      seedResetState()

      await expect(call('orchestration.reset', params)).rejects.toThrow()
      expect(db.getInbox()).toHaveLength(1)
      expect(db.listTasks()).toHaveLength(1)
    })

    it('ignores false scopes when exactly one scope is true', async () => {
      setup()
      seedResetState()

      const result = (await call('orchestration.reset', { all: false, tasks: true })) as {
        reset: string
      }

      expect(result.reset).toBe('tasks')
      expect(db.getInbox()).toHaveLength(1)
      expect(db.listTasks()).toHaveLength(0)
    })

    it('ignores non-boolean scopes when exactly one real boolean scope is true', async () => {
      setup()
      seedResetState()

      const result = (await call('orchestration.reset', { all: 'true', messages: true })) as {
        reset: string
      }

      expect(result.reset).toBe('messages')
      expect(db.getInbox()).toHaveLength(0)
      expect(db.listTasks()).toHaveLength(1)
    })
  })
})
